package query

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/answer"
	"github.com/ChrAlpha/tmux-agent-experience/internal/codexsvc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/codexsvc/svctest"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/inbox"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/sockettest"
)

// daemonHolding serves a Codex control socket that replays the given
// command approvals of thread "th", turn "tu", by item id, to a client that
// joins.
func daemonHolding(t *testing.T, items ...string) *codexsvc.Client {
	t.Helper()
	sock := filepath.Join(sockettest.Dir(t), "s")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		c, err := svctest.Accept(conn)
		if err != nil {
			return
		}
		defer c.Close()
		for {
			m, err := c.Read()
			if err != nil {
				return
			}
			_ = c.Reply(m.ID, map[string]string{})
			if m.Method == "thread/resume" {
				for i, item := range items {
					_ = c.Send(map[string]any{"id": i + 1, "method": codexsvc.CommandApproval, "params": map[string]string{"threadId": "th", "turnId": "tu", "itemId": item}})
				}
			}
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	t.Cleanup(cancel)
	c, err := codexsvc.Dial(ctx, sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

// requestAfter is the request a session names after trs, for the prompt
// of tool.
func requestAfter(t *testing.T, tool string, trs ...adapter.Transition) session.Request {
	t.Helper()
	rec := session.Record{Agent: proc.Codex, ID: "th", Main: adapter.Working, Turn: "tu"}
	for _, tr := range trs {
		rec, _ = session.Apply(rec, tr, time.Now())
	}
	for _, q := range rec.Requests {
		if q.Prompt.Tool == tool {
			return q
		}
	}
	t.Fatalf("no request for %s: %+v", tool, rec.Requests)
	return session.Request{}
}

func started(tool, call string) adapter.Transition {
	return adapter.Transition{Action: adapter.Start, Turn: "tu", Call: adapter.Call{Tool: tool, ID: call}}
}

func asks(tool, id string) adapter.Transition {
	return adapter.Transition{Action: adapter.Ask, Turn: "tu", Prompt: adapter.Prompt{Tool: tool}, Request: id}
}

func TestApprovalIsTheRequestsCall(t *testing.T) {
	ctx := context.Background()
	s := Session{Agent: proc.Codex, ID: "th"}

	// Bash's request stays open while its approved command runs; write_stdin
	// asks through a command approval too. Only the call tells them apart.
	stale := requestAfter(t, "Bash", started("Bash", "a"), asks("Bash", "r1"), started("write_stdin", "b"), asks("write_stdin", "r2"))
	if _, m, err := pendingApproval(ctx, daemonHolding(t, "b"), s, stale); !isRefused(err, RefuseChanged) {
		t.Fatalf("the Bash request took write_stdin's approval: %s %v", m.Params, err)
	}
	asking := requestAfter(t, "write_stdin", started("Bash", "a"), asks("Bash", "r1"), started("write_stdin", "b"), asks("write_stdin", "r2"))
	if _, m, err := pendingApproval(ctx, daemonHolding(t, "a2", "b"), s, asking); err != nil || string(m.ID) != "2" {
		t.Fatalf("write_stdin's approval: %s %v", m.ID, err)
	}

	// Two Bash calls running when it asks: either may be asking.
	either := requestAfter(t, "Bash", started("Bash", "a"), started("Bash", "b"), asks("Bash", "r1"))
	if _, _, err := pendingApproval(ctx, daemonHolding(t, "a", "b"), s, either); !errors.Is(err, ErrAmbiguous) {
		t.Fatalf("a request about either call: %v", err)
	}
}

func isRefused(err error, reason string) bool {
	var r *RefusedError
	return errors.As(err, &r) && r.Reason == reason
}

// A decision for a dialog Claude Code's status shows closed is not handed to
// its answer hook, which may not have looked yet: the request closes under
// the session's lock, as the person answered it, and answer is refused.
func TestAnswerRefusesADialogTheAgentShowsClosed(t *testing.T) {
	ctx := context.Background()
	log := eventlog.Open(t.TempDir())
	store := session.Store{Dir: log.Dir}
	tb, err := proc.Snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	self, ok := tb.Get(os.Getpid())
	if !ok || self.Start == "" {
		t.Fatal("this process is not in its own process table")
	}
	status := filepath.Join(t.TempDir(), "status.json")
	rec := session.Record{
		Agent: proc.Claude, ID: "c1", Main: adapter.Working, Turn: "t1", LastHookAt: time.Now().Add(-time.Second),
		Host: session.Host{PID: self.PID, Start: self.Start, Role: proc.Terminal}, StatusFile: status,
		Requests: []session.Request{{ID: "r1", Prompt: adapter.Prompt{Tool: "Bash"}, Turn: "t1", Hook: true, Since: time.Now().UTC()}},
	}
	if err := store.Put(ctx, rec); err != nil {
		t.Fatal(err)
	}
	ln, err := answer.Listen(ctx, log.Dir, "r1")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	waiting, stop := context.WithCancel(ctx)
	defer stop()
	printed := make(chan []byte, 1)
	go answer.Wait(waiting, ln, answer.Asked{Tool: "Bash"}, func(out []byte) error { printed <- out; return nil })
	body, _ := json.Marshal(map[string]any{"sessionId": "c1", "status": "busy", "statusUpdatedAt": time.Now().UnixMilli(), "procStart": self.Start})
	if err := os.WriteFile(status, body, 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = answerHook(ctx, log, Session{ID: "c1", Agent: proc.Claude, Runtime: string(proc.Terminal)}, "r1", answer.Decision{Behavior: answer.Allow}, Caller{})
	var refused *RefusedError
	if !errors.As(err, &refused) || refused.Reason != RefuseChanged {
		t.Fatalf("answer = %v, want refused changed", err)
	}
	select {
	case out := <-printed:
		t.Fatalf("the hook printed %s", out)
	default:
	}
	got, ok, err := store.Get(ctx, proc.Claude, "c1")
	if err != nil || !ok || len(got.Requests) != 0 || got.State() != adapter.Working {
		t.Fatalf("session = %+v, %v, %v", got, ok, err)
	}
	events, err := log.Since(ctx, 0)
	if err != nil || len(events) != 1 || events[0].Event != eventlog.Working {
		t.Fatalf("events = %+v, %v", events, err)
	}
}

func TestInboxAnswerError(t *testing.T) {
	wrapped := fmt.Errorf("%w: invalid request", inbox.ErrNotTaken)
	if err := inboxAnswerError(wrapped); !isRefused(err, RefuseUnsupported) {
		t.Fatalf("wrapped ErrNotTaken = %v, want refused unsupported", err)
	}
	transport := io.EOF
	if err := inboxAnswerError(transport); !errors.Is(err, transport) || isRefused(err, RefuseUnsupported) || isRefused(err, RefuseChanged) || errors.Is(err, answer.ErrInvalid) {
		t.Fatalf("transport error = %v, want preserved EOF", err)
	}
}
