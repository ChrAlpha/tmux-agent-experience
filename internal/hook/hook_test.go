package hook

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/notify"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// Alert raises only kinds notify knows, which @tmag-alert names and info's
// notify counts. A turn that ends for an agent that asked for it raises none,
// unless it failed; what the session asks raises one whoever asked.
func TestAlert(t *testing.T) {
	// in is a session in state, in turn p1, that answered an ask in turn
	// answered ("" for none) and whose main agent's kind is kind.
	in := func(state, answered, kind string) session.Record {
		r := session.Record{Agent: proc.Claude, ID: "s1", Turn: "p1", MainKind: kind}
		switch state {
		case adapter.Blocked:
			r.Main, r.Requests = adapter.Working, []session.Request{{ID: "q1", Prompt: adapter.Prompt{Tool: "Bash"}}}
		case adapter.Working, adapter.Idle:
			r.Main = state
		}
		if answered != "" {
			r.Answered = &eventlog.Answered{To: eventlog.Actor{Agent: proc.Codex, Session: "a1"}, Turn: answered}
		}
		return r
	}
	for _, c := range []struct {
		name, prev, next, answered, kind, want string
	}{
		{"a request", "working", "blocked", "", "", "blocked"},
		{"a first request", "", "blocked", "", "", "blocked"},
		{"a request still open", "blocked", "blocked", "", "", ""},
		{"a turn that ends", "working", "idle", "", "", "finished"},
		{"a request answered", "blocked", "working", "", "", ""},
		{"an idle report", "idle", "idle", "", "", ""},
		{"a first idle report", "", "idle", "", "", ""},
		{"a turn an agent collects", "working", "idle", "p1", "", ""},
		{"a turn an agent asked for that failed", "working", "idle", "p1", adapter.KindError, "finished"},
		{"a turn after one an agent collected", "working", "idle", "p0", "", "finished"},
		{"a request after a turn an agent collected", "working", "blocked", "p1", "", "blocked"},
	} {
		got := Alert(in(c.prev, "", ""), in(c.next, c.answered, c.kind))
		if got != c.want {
			t.Errorf("%s: Alert = %q, want %q", c.name, got, c.want)
		}
		if got != "" && !slices.Contains(notify.Kinds, got) {
			t.Errorf("%s: Alert = %q, which is not one of notify.Kinds", c.name, got)
		}
	}
}

// A hook reconciles at a session's start and end, and when it changes how
// the session's host runs it; a session's first host, or the same one,
// keeps tool hooks off the full scan.
func TestReconciles(t *testing.T) {
	terminal := session.Host{PID: 7, Start: "s", Role: proc.Terminal}
	service := session.Host{PID: 7, Start: "s", Role: proc.Service}
	tool := adapter.Payload{HookEventName: "PreToolUse"}
	for _, c := range []struct {
		name       string
		p          adapter.Payload
		prev, next session.Host
		want       bool
	}{
		{"a session's start", adapter.Payload{HookEventName: "SessionStart"}, terminal, terminal, true},
		{"its first host", tool, session.Host{}, terminal, false},
		{"the same host", tool, terminal, terminal, false},
		{"a host that turns to serve a program", tool, terminal, service, true},
		{"one that turns back", tool, service, terminal, true},
	} {
		prev, next := session.Record{ID: "s1", Host: c.prev}, session.Record{ID: "s1", Host: c.next}
		if got := reconciles(c.p, prev, next); got != c.want {
			t.Errorf("%s: reconciles = %v", c.name, got)
		}
	}
}

// filler reads n bytes of x, without holding them.
type filler struct{ n int }

var xs = bytes.Repeat([]byte{'x'}, 32<<10)

func (f *filler) Read(p []byte) (int, error) {
	if f.n == 0 {
		return 0, io.EOF
	}
	n := copy(p[:min(len(p), f.n)], xs)
	f.n -= n
	return n, nil
}

// stop is a Stop whose last assistant message is size bytes long.
func stop(session string, size int) io.Reader {
	return io.MultiReader(
		strings.NewReader(`{"session_id":"`+session+`","hook_event_name":"Stop","prompt_id":"turn","last_assistant_message":"`),
		&filler{n: size},
		strings.NewReader(`"}`))
}

// stopHook runs a Stop hook outside any agent's process tree and tmux server.
func stopHook(t *testing.T, ctx context.Context, payload io.Reader) (string, error) {
	t.Helper()
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	root := t.TempDir()
	none := Sources{Lineage: func(context.Context, int) (*proc.Table, error) { return proc.NewTable(nil), nil }}
	return root, Run(ctx, Input{Agent: proc.Claude, Payload: payload, Log: eventlog.Open(root), Sources: none})
}

// unchanged fails the test if a hook left a session or an event in root.
func unchanged(t *testing.T, root string) {
	t.Helper()
	for _, name := range []string{"sessions", "events.jsonl"} {
		if _, err := os.Stat(filepath.Join(root, name)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("the hook wrote %s: %v", name, err)
		}
	}
}

// A Stop whose last message runs to megabytes is recorded without the hook
// holding the message: it allocates a small part of what it reads.
func TestHookPassesOverALargeStop(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	const size = 16 << 20
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	root, err := stopHook(t, ctx, stop("large", size))
	runtime.ReadMemStats(&after)
	if err != nil {
		t.Fatal(err)
	}
	if grew := after.TotalAlloc - before.TotalAlloc; grew > size/16 {
		t.Errorf("a hook allocated %d bytes for a %d-byte payload", grew, size)
	}
	rec, ok, err := (session.Store{Dir: root}).Get(ctx, proc.Claude, "large")
	if err != nil || !ok || rec.State() != adapter.Idle || rec.Turn != "turn" {
		t.Fatalf("record %+v, found %v: %v", rec, ok, err)
	}
}

// A payload longer than maxPayload changes nothing.
func TestHookRefusesAnOversizedPayload(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	root, err := stopHook(t, ctx, stop("oversized", maxPayload))
	if err == nil || !strings.Contains(err.Error(), "exceeds") {
		t.Fatalf("an oversized payload: %v", err)
	}
	unchanged(t, root)
}

// cancelling reads r as a stream the CLI owns does (contextio.Own), and
// cancels ctx once n bytes are read: from then on it reads only ctx's error.
type cancelling struct {
	r      io.Reader
	n      int
	ctx    context.Context
	cancel context.CancelFunc
}

func (c *cancelling) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := c.r.Read(p)
	if c.n -= n; c.n <= 0 {
		c.cancel()
	}
	return n, err
}

// A hook whose budget ends while it reads a large payload changes nothing,
// however much of it was read.
func TestHookCanceledWithinAPayloadChangesNothing(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	payload := &cancelling{r: stop("canceled", 8<<20), n: 4 << 20, ctx: ctx, cancel: cancel}
	root, err := stopHook(t, ctx, payload)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("a payload read past the budget: %v", err)
	}
	unchanged(t, root)
}

// lateReader delivers data with io.EOF in one read and cancels ctx as it
// returns, exercising the boundary where decoding ends after the budget did.
type lateReader struct {
	data   []byte
	cancel context.CancelFunc
}

func (r *lateReader) Read(p []byte) (int, error) {
	n := copy(p, r.data)
	r.data = r.data[n:]
	r.cancel()
	return n, io.EOF
}

// A payload decoded after the budget ends changes nothing, while a payload
// DecodeReader already refused reports that refusal rather than a timeout.
func TestHookDecodeErrorAndBudgetPrecedence(t *testing.T) {
	t.Run("valid payload past budget", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		r := &lateReader{data: []byte(`{"session_id":"late","hook_event_name":"Stop"}`), cancel: cancel}
		root, err := stopHook(t, ctx, r)
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("valid payload past budget: %v", err)
		}
		unchanged(t, root)
	})
	t.Run("refused payload past budget", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		r := &lateReader{data: []byte(`{`), cancel: cancel}
		root, err := stopHook(t, ctx, r)
		if !errors.Is(err, io.ErrUnexpectedEOF) {
			t.Fatalf("refused payload past budget: %v", err)
		}
		unchanged(t, root)
	})
}
