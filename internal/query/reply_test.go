package query

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

func TestAgyImmediateMessageStaysInTheExecution(t *testing.T) {
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	ctx := t.Context()
	store := session.Store{Dir: t.TempDir()}
	rec := session.Record{Agent: "agy", ID: "agi", Transcript: filepath.Join(t.TempDir(), "steps.jsonl")}
	hook := func(fields string) {
		t.Helper()
		p, err := adapter.DecodeAgy([]byte(`{"conversationId":"agi",` + fields + `}`))
		if err != nil {
			t.Fatal(err)
		}
		rec, _ = session.Apply(rec, adapter.Map("agy", p), time.Now())
	}
	hook(`"hookEventName":"PreInvocation","invocationNum":0,"initialNumSteps":3`)
	hook(`"hookEventName":"PreInvocation","invocationNum":1,"initialNumSteps":4`)
	hook(`"hookEventName":"Stop"`)
	const steps = `{"step_index":0,"type":"USER_INPUT","content":"previous"}
{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","content":"one"}
{"step_index":2,"type":"USER_INPUT","content":"start"}
{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","content":"two"}
{"step_index":4,"type":"USER_INPUT","content":"steer"}
{"step_index":5,"type":"PLANNER_RESPONSE","status":"DONE","content":"three"}
`
	prefix, _, _ := strings.Cut(steps, `{"step_index":5`)
	if err := os.WriteFile(rec.Transcript, []byte(prefix), 0600); err != nil {
		t.Fatal(err)
	}
	if err := store.Put(ctx, rec); err != nil {
		t.Fatal(err)
	}
	if _, pending, err := Turn(ctx, store, rec.ID, "3"); err != nil || pending.Reply != "" || len(pending.Updates) != 1 || pending.Updates[0].Text != "two" {
		t.Fatalf("pending continuation: %+v, %v", pending, err)
	}
	if err := os.WriteFile(rec.Transcript, []byte(steps), 0600); err != nil {
		t.Fatal(err)
	}
	if err := store.Put(ctx, rec); err != nil {
		t.Fatal(err)
	}
	_, turns, _, err := Turns(ctx, store, rec.ID, 3, "")
	if err != nil || len(turns) != 2 || turns[1].ID != "3" || len(turns[1].Prompts) != 2 || turns[1].Prompts[1].Text != "steer" || len(turns[1].Updates) != 1 || turns[1].Updates[0].Text != "two" {
		t.Fatalf("immediate delivery: %+v, %v", turns, err)
	}
	if _, last, err := LastReply(ctx, store, rec.ID); err != nil || last.ID != "3" || last.Reply != "three" {
		t.Fatalf("last reply: %+v, %v", last, err)
	}
	if _, named, err := Turn(ctx, store, rec.ID, "3"); err != nil || named.Reply != "three" {
		t.Fatalf("named turn: %+v, %v", named, err)
	}
	hook(`"hookEventName":"PreInvocation","invocationNum":0,"initialNumSteps":7`)
	hook(`"hookEventName":"Stop"`)
	if err := os.WriteFile(rec.Transcript, []byte(steps+`{"step_index":6,"type":"USER_INPUT","content":"queued"}
{"step_index":7,"type":"PLANNER_RESPONSE","status":"DONE","content":"four"}
`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := store.Put(ctx, rec); err != nil {
		t.Fatal(err)
	}
	if _, prev, _, err := Turns(ctx, store, rec.ID, 1, "7"); err != nil || len(prev) != 1 || prev[0].ID != "3" || prev[0].Reply != "three" {
		t.Fatalf("page: %+v, %v", prev, err)
	}
}

// Claude Code may write a turn's reply to its transcript after the Stop
// hook that ended the turn: a transcript that holds the turn's prompt and
// no reply yet is read again until the reply is there, and only a turn
// that still has none once the agent had time to write it ended without one.
func TestLastReplyWaitsForTheReplyToBeWritten(t *testing.T) {
	// Load discovers panes; keep it to a scratch tmux namespace, never the
	// developer's server.
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	setup := func(t *testing.T) (session.Store, func(string)) {
		path := filepath.Join(t.TempDir(), "s.jsonl")
		write := func(entry string) {
			f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
			if err != nil {
				t.Error(err)
				return
			}
			defer f.Close()
			if _, err := f.WriteString(entry + "\n"); err != nil {
				t.Error(err)
			}
		}
		write(`{"type":"user","promptId":"t1","origin":{"kind":"human"},"message":{"role":"user","content":"hi"}}`)
		store := session.Store{Dir: t.TempDir()}
		rec := session.Record{Agent: "claude", ID: "session-1", Main: "idle", Turn: "t1", Transcript: path}
		if err := store.Put(context.Background(), rec); err != nil {
			t.Fatal(err)
		}
		return store, write
	}
	t.Run("written late", func(t *testing.T) {
		t.Parallel()
		store, write := setup(t)
		time.AfterFunc(500*time.Millisecond, func() {
			write(`{"type":"assistant","message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"m1","role":"assistant","content":[{"type":"text","text":"hello"}]}}`)
		})
		if _, r, err := LastReply(context.Background(), store, "session-1"); err != nil || r.ID != "t1" || r.Reply != "hello" {
			t.Fatalf("a reply written after the turn ended: %+v %v", r, err)
		}
	})
	t.Run("never written", func(t *testing.T) {
		t.Parallel()
		store, _ := setup(t)
		started := time.Now()
		_, _, err := LastReply(context.Background(), store, "session-1")
		if !errors.Is(err, ErrNoReply) || !strings.Contains(err.Error(), "ended without one") {
			t.Fatalf("a turn without a reply: %v", err)
		}
		if waited := time.Since(started); waited < transcriptLag {
			t.Fatalf("a turn without a reply yet was taken as ended after %s", waited)
		}
	})
}

// A turn the main agent ended has its reply, whatever runs on after it: the
// background work its Stop listed, or a subagent of that work asking the
// person something. A turn the main agent still runs has none yet.
func TestLastReplyOnceTheMainAgentEndedItsTurn(t *testing.T) {
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	path := filepath.Join(t.TempDir(), "s.jsonl")
	lines := `{"type":"user","promptId":"t1","origin":{"kind":"human"},"message":{"role":"user","content":"look into it"}}
{"type":"assistant","message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"m1","role":"assistant","content":[{"type":"text","text":"half done; the rest runs in the background"}]}}
`
	if err := os.WriteFile(path, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	asks := []session.Request{{ID: "r1", Prompt: adapter.Prompt{Agent: "a7", Tool: "Bash"}}}
	for _, c := range []struct {
		name  string
		rec   session.Record
		state string
		reply string
	}{
		{"background work", session.Record{Main: adapter.Idle, Background: []string{"a7"}}, adapter.Working, "half done; the rest runs in the background"},
		{"a subagent asks", session.Record{Main: adapter.Idle, Background: []string{"a7"}, Requests: asks}, adapter.Blocked, "half done; the rest runs in the background"},
		{"the main agent works", session.Record{Main: adapter.Working}, adapter.Working, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			store := session.Store{Dir: t.TempDir()}
			rec := c.rec
			rec.Agent, rec.ID, rec.Turn, rec.Transcript = "claude", "session-1", "t1", path
			if err := store.Put(context.Background(), rec); err != nil {
				t.Fatal(err)
			}
			s, r, err := LastReply(context.Background(), store, "session-1")
			if s.State != c.state {
				t.Fatalf("state = %s, want %s", s.State, c.state)
			}
			var refused *RefusedError
			switch {
			case c.reply == "" && (!errors.As(err, &refused) || refused.Reason != RefuseBusy):
				t.Fatalf("a turn the main agent runs: %+v %v", r, err)
			case c.reply != "" && (err != nil || r.ID != "t1" || r.Reply != c.reply):
				t.Fatalf("a turn the main agent ended: %+v %v", r, err)
			}
		})
	}
}
