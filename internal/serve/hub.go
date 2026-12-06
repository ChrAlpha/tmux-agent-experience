package serve

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"slices"
	"strconv"
	"sync"
)

const (
	// keptEvents bounds the events a hub keeps since its watch's last
	// snapshot, for a subscription that resumes to replay.
	keptEvents = 512
	// pending bounds the documents a subscription has yet to send: one that
	// falls further behind ends, and its client resumes from its cursor.
	pending = 256
)

// A hub shares one local watch among the subscriptions to /v2/watch that run
// at once, so that a person's browser windows and phone cost serve one watch,
// not one each. The first subscription starts it, on its cursor, and the
// last one to end stops it: while none runs, no watch does. Each document of
// the watch goes to every subscription as it comes. A subscription that
// joins a running watch first sends, from what the hub keeps, the events
// after its cursor and the latest pane list, as a watch that resumes would,
// or, when the hub cannot vouch for every one of them, a snapshot of its own.
type hub struct {
	run Runner
	mu  sync.Mutex
	cur *upstream // the watch that runs, if one does
}

// upstream is one local watch and the subscriptions that share it.
type upstream struct {
	cancel context.CancelFunc
	subs   map[chan frame]struct{} // each open until it leaves; none once the watch stopped
	// after is the cursor the watch vouches for: it sent, or will send,
	// every event after it, and events holds those it sent since, at most
	// keptEvents of them; -1 until a watch without a cursor sends its
	// snapshot. A watch sends its events in order without a gap, and a
	// snapshot whenever it cannot.
	after  int64
	events []frame
	panes  frame // the latest pane list, as a panes document, if any
}

// subscription is one client's share of a watch.
type subscription struct {
	up     *upstream
	frames chan frame
}

// frame is a document of the watch as the stream sends it.
type frame struct {
	typ string // the document's type: snapshot, event or panes; or another
	seq int64  // a snapshot's or an event's sequence number, its SSE id
	sse string // the frame as the stream sends it
}

// subscribe adds a subscription whose client resumes after cursor, or 0 for
// none. Its documents come on its frames, after those of replay; with fresh,
// it sends a snapshot of its own first, and skips the events the snapshot
// shows.
func (h *hub) subscribe(ctx context.Context, cursor int64) (sub subscription, replay []frame, fresh bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	up := h.cur
	started := up == nil
	if started {
		up = h.start(ctx, cursor)
	}
	sub = subscription{up: up, frames: make(chan frame, pending)}
	up.subs[sub.frames] = struct{}{}
	if started {
		return sub, nil, false
	}
	replay, ok := up.since(cursor)
	return sub, replay, !ok
}

// leave ends sub; the watch stops with the last subscription to leave.
func (h *hub) leave(sub subscription) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.drop(sub.up, sub.frames)
}

// start runs a watch from cursor. h.mu is held: the watch's first document
// waits for the subscription that starts it.
func (h *hub) start(ctx context.Context, cursor int64) *upstream {
	args, after := []string{"watch"}, int64(-1)
	if cursor > 0 {
		args, after = append(args, "--since", strconv.FormatInt(cursor, 10)), cursor
	}
	// The watch outlives the request that starts it, and keeps its owner
	// grant, which spares it looking up a caller its documents never carry.
	ctx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	up := &upstream{cancel: cancel, subs: map[chan frame]struct{}{}, after: after}
	reader, writer := io.Pipe()
	go func() { defer writer.Close(); h.run(ctx, args, nil, writer, io.Discard) }()
	go func() {
		sc := bufio.NewScanner(reader)
		sc.Buffer(make([]byte, 64<<10), 16<<20)
		for sc.Scan() {
			if !json.Valid(sc.Bytes()) {
				continue
			}
			f, panes := read(sc.Bytes())
			h.mu.Lock()
			h.relay(up, f, panes)
			h.mu.Unlock()
		}
		// The watch ended, or wrote a line past the scanner's bound: a watch
		// still writing stops, and its subscriptions end, the last stopping it.
		reader.Close()
		h.mu.Lock()
		defer h.mu.Unlock()
		for c := range up.subs {
			h.drop(up, c)
		}
	}()
	h.cur = up
	return up
}

// relay keeps what a resuming subscription replays of f, and sends f to
// every subscription; one that has fallen too far behind leaves instead.
// For a snapshot, panes is its pane list as a panes document.
func (h *hub) relay(up *upstream, f, panes frame) {
	switch f.typ {
	case "snapshot":
		up.after, up.events, up.panes = f.seq, nil, panes
	case "event":
		if len(up.events) == keptEvents {
			up.after = up.events[0].seq
			up.events = slices.Delete(up.events, 0, 1)
		}
		up.events = append(up.events, f)
	case "panes":
		up.panes = f
	}
	for c := range up.subs {
		select {
		case c <- f:
		default:
			h.drop(up, c)
		}
	}
}

// drop closes a subscription's frames, unless it left already, and stops
// the watch after its last one. h.mu is held.
func (h *hub) drop(up *upstream, c chan frame) {
	if _, ok := up.subs[c]; !ok {
		return
	}
	delete(up.subs, c)
	close(c)
	if len(up.subs) == 0 {
		h.stop(up)
	}
}

// stop ends a watch, which a subscription that comes next starts anew. h.mu
// is held.
func (h *hub) stop(up *upstream) {
	up.cancel()
	if h.cur == up {
		h.cur = nil
	}
}

// since is what a subscription that resumes after cursor sends first, as a
// watch that resumes would: the events after it and the latest pane list;
// ok is false unless the watch vouches for every event after cursor up to
// its last.
func (up *upstream) since(cursor int64) (replay []frame, ok bool) {
	last := up.after
	if n := len(up.events); n > 0 {
		last = up.events[n-1].seq
	}
	// A watch that vouches for none has kept none: last is -1.
	if cursor <= 0 || cursor < up.after || cursor > last {
		return nil, false
	}
	for _, e := range up.events {
		if e.seq > cursor {
			replay = append(replay, e)
		}
	}
	if up.panes.sse != "" {
		replay = append(replay, up.panes)
	}
	return replay, true
}

// read reads a document of the watch into its frame; for a snapshot, panes
// is its pane list as the panes document a watch sends.
func read(doc []byte) (f, panes frame) {
	var d struct {
		Schema string          `json:"schema"`
		Type   string          `json:"type"`
		Seq    int64           `json:"seq"`
		Panes  json.RawMessage `json:"panes"`
		Event  struct {
			Seq int64 `json:"seq"`
		} `json:"event"`
	}
	_ = json.Unmarshal(doc, &d)
	f.typ = d.Type
	switch d.Type {
	case "snapshot":
		f.seq = d.Seq
		if len(d.Panes) > 0 {
			panes = frame{typ: "panes", sse: sse("", document(map[string]any{"schema": d.Schema, "type": "panes", "panes": d.Panes}))}
		}
	case "event":
		f.seq = d.Event.Seq
	default:
		f.sse = sse("", doc)
		return f, panes
	}
	f.sse = sse(strconv.FormatInt(f.seq, 10), doc)
	return f, panes
}

// sse is a document as one SSE frame, with its id if it has one.
func sse(id string, doc []byte) string {
	if id != "" {
		id = "id: " + id + "\n"
	}
	return id + "event: doc\ndata: " + string(doc) + "\n\n"
}

// document encodes fields as a watch writes a document: keys in order and
// HTML as it is, so that a document made of another's parts is the one the
// watch would have written.
func document(fields map[string]any) []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(fields)
	return bytes.TrimSuffix(b.Bytes(), []byte("\n"))
}
