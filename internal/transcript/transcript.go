// Package transcript reads a session's turns, what the agent was asked, what
// it wrote on its way and what it answered, from the transcript it writes,
// in the agent's own format.
//
// tmag stores no content: it reads a transcript only when a command asks for
// turns or a reply, prints what it found and keeps nothing.
package transcript

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ChrAlpha/tmux-agent-experience/internal/contextio"
)

// maxLine bounds a transcript line tmag decodes. A longer one is not held,
// and fails the read: it may be a turn's prompt, whose turn tmag could then
// not tell from the one before.
const maxLine = 64 << 20

// ErrLineTooLong is a read that met a transcript line longer than tmag
// decodes before it had the turns asked for.
var ErrLineTooLong = fmt.Errorf("a transcript line exceeds %d MiB", maxLine>>20)

// Formats, as eventlog.Transcript names them.
const (
	ClaudeJSONL  = "claude-jsonl"
	CodexRollout = "codex-rollout"
	PiJSONL      = "pi-jsonl"
	AgyJSONL     = "agy-jsonl"
)

// ErrNoTurn reports a transcript that holds no turn yet, or none of the id
// a read names.
var ErrNoTurn = errors.New("no such turn in the transcript")

// Turn is one turn of a session as the agent's transcript tells it.
type Turn struct {
	// ID names the turn as the agent's hooks do.
	ID string `json:"id"`
	// Prompts are what the turn was given: the prompt that started it, if
	// it had one, then those that arrived while it ran.
	Prompts []Prompt `json:"prompts"`
	// Reply is the text of the message that ended the turn: "" while the
	// turn runs, and when it ended without one.
	Reply string `json:"reply"`
	// Cut says Turns cut Reply at its bound, which Last does not: what
	// Reply ends with tells nothing of it.
	Cut bool `json:"cut,omitempty"`
	// Since is the time of the turn's first line the transcript holds, and
	// Until that of its last as far as written: when the turn ended, or,
	// while it runs, when it last wrote. Each is zero when the transcript
	// gives no time.
	Since time.Time `json:"since,omitzero"`
	Until time.Time `json:"until,omitzero"`
	// Updates are what the agent wrote in the turn on its way, oldest
	// first: the text of each of its messages but the one that gives the
	// reply, and the narration Claude Code shows as text. EarlierUpdates
	// counts those before them that a read left out.
	Updates        []Update `json:"updates,omitempty"`
	EarlierUpdates int      `json:"earlier_updates,omitempty"`
}

// Prompt is a prompt a turn was given, and when, zero when the transcript
// does not say. From labels a source other than the person: peer for another
// session, "codex ID" for a named source thread, tmag for its own notice and
// task for a background task's notice. An agent's prompt through tmag keeps
// the first line tmag wrote for it.
type Prompt struct {
	Text string    `json:"text"`
	From string    `json:"from,omitempty"`
	At   time.Time `json:"at,omitzero"`
}

// Update is a message the agent wrote in a turn other than its reply: its
// text, and when it wrote it, zero when the transcript does not say. Cut
// says Turns cut Text at its bound.
type Update struct {
	Text string    `json:"text"`
	At   time.Time `json:"at,omitzero"`
	Cut  bool      `json:"cut,omitempty"`
}

// Bounds of what Turns returns, whatever the transcript holds.
const (
	MaxTurns   = 20
	maxPrompts = 10       // per turn: the first and the last ones
	maxText    = 16 << 10 // bytes of a prompt or a reply
	maxUpdates = 20       // per turn: the last ones
	maxUpdate  = 2 << 10  // bytes of an update
)

// Turns returns the last n turns the transcript at path holds before the
// turn named before, or its last n when before is "", oldest first, as far
// as they are written: the last one may be running. Each keeps within the
// bounds above. earlier says whether the transcript holds a turn before the
// first of them. A transcript that holds no turn named before is ErrNoTurn.
func Turns(ctx context.Context, path, format string, n int, before string, continuations ...int) (turns []Turn, earlier bool, err error) {
	if n < 1 || n > MaxTurns {
		return nil, false, fmt.Errorf("read 1 to %d turns", MaxTurns)
	}
	p, err := read(ctx, path, format, maxLine, func() *page { return &page{n: n, before: before, found: before == ""} }, continuations...)
	switch {
	case err != nil:
		return nil, false, err
	case !p.found:
		return nil, false, ErrNoTurn
	}
	turns = make([]Turn, 0, len(p.turns))
	for _, t := range slices.Backward(p.turns) {
		turns = append(turns, Bound(t))
	}
	return turns, p.earlier, nil
}

// Last returns the last turn the transcript at path holds, as far as it is
// written, nothing of it cut: what read --last prints once the turn ends.
func Last(ctx context.Context, path, format string, continuations ...int) (Turn, error) {
	return Whole(ctx, path, format, "", continuations...)
}

// Whole returns the last turn named id the transcript at path holds, or its
// last turn when id is "", as far as it is written, nothing of it cut, or
// ErrNoTurn when it holds none.
func Whole(ctx context.Context, path, format, id string, continuations ...int) (Turn, error) {
	s, err := read(ctx, path, format, maxLine, func() *named { return &named{id: id} }, continuations...)
	switch {
	case err != nil:
		return Turn{}, err
	case s.turn == nil:
		return Turn{}, ErrNoTurn
	}
	t := *s.turn
	if t.Prompts == nil {
		t.Prompts = []Prompt{}
	}
	return t, nil
}

// Named is the turn named id among turns, whole, or ErrNoTurn.
func Named(turns []Turn, id string) (Turn, error) {
	for _, t := range turns {
		if t.ID == id {
			if t.Prompts == nil {
				t.Prompts = []Prompt{}
			}
			return t, nil
		}
	}
	return Turn{}, ErrNoTurn
}

// A selection takes a transcript's turns, last first, and keeps those a read
// gives.
type selection interface {
	// take is given the next turn back and says whether the selection has
	// what it needs.
	take(t Turn) (done bool)
	// kept are the turns it keeps, last first.
	kept() []Turn
}

// page selects the n turns before the one named before, or the last n when
// before is "", and learns whether the transcript holds one before them.
type page struct {
	n       int
	before  string
	found   bool   // the turn named before is read, or before is ""
	turns   []Turn // last first
	earlier bool
}

func (p *page) take(t Turn) bool {
	switch {
	case !p.found:
		p.found = t.ID == p.before
	case len(p.turns) < p.n:
		p.turns = append(p.turns, t)
	default:
		p.earlier = true
		return true
	}
	return false
}

func (p *page) kept() []Turn { return p.turns }

// named selects the last turn named id, or the last turn when id is "".
type named struct {
	id   string
	turn *Turn
}

func (s *named) take(t Turn) bool {
	if s.id != "" && t.ID != s.id {
		return false
	}
	s.turn = &t
	return true
}

func (s *named) kept() []Turn {
	if s.turn == nil {
		return nil
	}
	return []Turn{*s.turn}
}

// A turnReader takes a transcript's lines, last first, and gives each turn
// once it has read the turn whole, with its prompts and updates in the
// order they came.
type turnReader interface {
	line(b []byte) (Turn, bool)
	// end gives the turn being read at the transcript's start.
	end() (Turn, bool)
}

// read gives a selection fresh makes the turns the transcript at path
// holds, last first, until it has what it needs, reading lines of at most
// max bytes, and returns it. Codex's turns interleave, so a selection first
// picks them by their starts alone, and a fresh one then takes the same
// turns with the picked ones read whole.
func read[S selection](ctx context.Context, path, format string, max int64, fresh func() S, continuations ...int) (S, error) {
	sel := fresh()
	f, err := os.Open(path)
	if err != nil {
		return sel, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return sel, err
	}
	// The file is read as it was when this started; a line being written
	// then comes incomplete, so it does not decode.
	var r turnReader
	switch format {
	case ClaudeJSONL:
		r = &claudeTurns{}
	case PiJSONL:
		r = &piTurns{}
	case AgyJSONL:
		r = &agyTurns{continuations: continuations}
	case CodexRollout:
		if err := scan(ctx, f, info.Size(), max, codexStarts{}, sel.take); err != nil {
			return sel, err
		}
		kept := sel.kept()
		if len(kept) == 0 {
			return sel, nil // a read of the same starts decides the same
		}
		picked := make(map[string]bool, len(kept))
		for _, t := range kept {
			picked[t.ID] = true
		}
		r, sel = &codexTurns{picked: picked}, fresh()
	default:
		return sel, fmt.Errorf("unknown transcript format %q", format)
	}
	return sel, scan(ctx, f, info.Size(), max, r, sel.take)
}

// scan gives take the turns r reads in the first size bytes of f, last
// first, until take has what it needs, reading lines of at most max bytes.
func scan(ctx context.Context, f io.ReaderAt, size, max int64, r turnReader, take func(Turn) bool) error {
	long, done := false, false
	err := contextio.Backward(ctx, f, size, max, func(b []byte, _ int64) bool {
		if b == nil {
			long = true
			return true
		}
		if b = bytes.TrimSpace(b); len(b) == 0 {
			return false
		}
		if t, ok := r.line(b); ok {
			done = take(t)
		}
		return done
	})
	if err == nil && long {
		err = ErrLineTooLong
	}
	if err != nil || done {
		return err
	}
	if t, ok := r.end(); ok {
		take(t)
	}
	return nil
}

// when is the time a transcript line gives, zero when it gives none tmag
// reads.
func when(s string) time.Time {
	t, _ := time.Parse(time.RFC3339Nano, s)
	return t
}

// words is the text of a message's content: a string, or blocks of which
// the text ones count.
func words(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	_ = json.Unmarshal(raw, &blocks)
	var texts []string
	for _, b := range blocks {
		if b.Type == "text" && b.Text != "" {
			texts = append(texts, b.Text)
		}
	}
	return strings.Join(texts, "\n\n")
}

// reversed returns the prompts read last first in the order they came.
func reversed(p []Prompt) []Prompt {
	p = slices.Clone(p)
	slices.Reverse(p)
	return p
}

// Bound keeps a turn within the bounds Turns promises: its first prompt and
// last ones, and its last updates, each text cut.
func Bound(t Turn) Turn {
	if t.Prompts == nil {
		t.Prompts = []Prompt{}
	}
	if len(t.Prompts) > maxPrompts {
		t.Prompts = append(t.Prompts[:1:1], t.Prompts[len(t.Prompts)-maxPrompts+1:]...)
	}
	for i := range t.Prompts {
		t.Prompts[i].Text, _ = cut(t.Prompts[i].Text, maxText)
	}
	t.Reply, t.Cut = cut(t.Reply, maxText)
	if over := len(t.Updates) - maxUpdates; over > 0 {
		t.Updates, t.EarlierUpdates = t.Updates[over:], t.EarlierUpdates+over
	}
	for i := range t.Updates {
		t.Updates[i].Text, t.Updates[i].Cut = cut(t.Updates[i].Text, maxUpdate)
	}
	return t
}

// cut ends s within most bytes, at a character's boundary, with an ellipsis,
// and says whether it cut it.
func cut(s string, most int) (string, bool) {
	if len(s) <= most {
		return s, false
	}
	const more = "…"
	end := most - len(more)
	for end > 0 && !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end] + more, true
}
