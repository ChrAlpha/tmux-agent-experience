// Package transcript reads a session's turns, what the agent was asked and
// what it answered, from the transcript it writes, in the agent's own format.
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
	"os"
	"slices"
	"strings"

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
)

// ErrNoTurn reports a transcript that holds no turn yet.
var ErrNoTurn = errors.New("no turn in the transcript")

// Turn is one turn of a session as the agent's transcript tells it.
type Turn struct {
	// ID names the turn as the agent's hooks do.
	ID string `json:"id"`
	// Prompts are what the turn was given: the prompt that started it, if
	// it had one, then those that arrived while it ran.
	Prompts []Prompt `json:"prompts"`
	// Reply is the text of the turn's final message once the turn ends, ""
	// when it ended without one. While the turn runs it is what the
	// transcript holds so far; Codex writes it when the turn ends.
	Reply string `json:"reply"`
	// Steps are, when a read asks for them, what the turn did on its way to
	// its reply, in the order it did them: the last maxSteps of them, after
	// Earlier others.
	Steps   []Step `json:"steps,omitempty"`
	Earlier int    `json:"earlier_steps,omitempty"`
}

// Prompt is a prompt a turn was given. From is who sent it when the
// transcript names someone other than the person: peer for another
// session's message, task for a background task's notice. A prompt an agent
// sent through tmag starts with the line tmag wrote for it.
type Prompt struct {
	Text string `json:"text"`
	From string `json:"from,omitempty"`
}

// Bounds of what Turns returns, whatever the transcript holds.
const (
	MaxTurns   = 20
	maxPrompts = 10       // per turn: the first and the last ones
	maxText    = 16 << 10 // bytes of a prompt or a reply
)

// Turns returns the last n turns the transcript at path holds, oldest first,
// as far as they are written: the last one may be running. With steps, each
// tells what it did too. Each keeps within the bounds above.
func Turns(ctx context.Context, path, format string, n int, steps bool) ([]Turn, error) {
	if n < 1 || n > MaxTurns {
		return nil, fmt.Errorf("read 1 to %d turns", MaxTurns)
	}
	turns, err := read(ctx, path, format, n, maxLine, steps)
	for i := range turns {
		turns[i] = bound(turns[i])
	}
	return turns, err
}

// Last returns the last turn the transcript at path holds, as far as it is
// written, its reply whole: what read --last prints once the turn ends.
func Last(ctx context.Context, path, format string) (Turn, error) {
	turns, err := read(ctx, path, format, 1, maxLine, false)
	switch {
	case err != nil:
		return Turn{}, err
	case len(turns) == 0:
		return Turn{}, ErrNoTurn
	}
	return turns[0], nil
}

// A turnReader takes a transcript's lines, last first, and gives each turn
// once it has read the turn whole, with its prompts in the order they came.
type turnReader interface {
	line(b []byte) (Turn, bool)
	// end gives the turn being read at the transcript's start.
	end() (Turn, bool)
}

// read returns the last n turns the transcript at path holds, oldest first,
// reading lines of at most max bytes, and their steps when asked.
func read(ctx context.Context, path, format string, n int, max int64, withSteps bool) ([]Turn, error) {
	var r turnReader
	switch format {
	case ClaudeJSONL:
		r = &claudeTurns{steps: steps{on: withSteps}}
	case CodexRollout:
		r = &codexTurns{steps: withSteps}
	case PiJSONL:
		r = &piTurns{steps: steps{on: withSteps}}
	default:
		return nil, fmt.Errorf("unknown transcript format %q", format)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if c, ok := r.(*codexTurns); ok {
		if c.picked, err = codexPick(ctx, f, info.Size(), max, n); err != nil {
			return nil, err
		}
	}
	// The file is read as it was when this started; a line being written
	// then comes incomplete, so it does not decode.
	var turns []Turn
	long := false
	err = contextio.Backward(ctx, f, info.Size(), max, func(b []byte, _ int64) bool {
		if b == nil {
			long = true
			return true
		}
		if b = bytes.TrimSpace(b); len(b) == 0 {
			return false
		}
		if t, ok := r.line(b); ok {
			turns = append(turns, t)
		}
		return len(turns) == n
	})
	if err == nil && long {
		err = ErrLineTooLong
	}
	if err != nil {
		return nil, err
	}
	if len(turns) < n {
		if t, ok := r.end(); ok {
			turns = append(turns, t)
		}
	}
	slices.Reverse(turns)
	return turns, nil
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

// bound keeps a turn within the bounds Turns promises: its first prompt and
// last ones, each text cut.
func bound(t Turn) Turn {
	if t.Prompts == nil {
		t.Prompts = []Prompt{}
	}
	if len(t.Prompts) > maxPrompts {
		t.Prompts = append(t.Prompts[:1:1], t.Prompts[len(t.Prompts)-maxPrompts+1:]...)
	}
	for i := range t.Prompts {
		t.Prompts[i].Text = cut(t.Prompts[i].Text)
	}
	t.Reply = cut(t.Reply)
	return t
}

// cut ends s within maxText bytes, at a character's boundary.
func cut(s string) string { return cutTo(s, maxText) }
