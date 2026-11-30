package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/answer"
	"github.com/ChrAlpha/tmux-agent-experience/internal/binpath"
	"github.com/ChrAlpha/tmux-agent-experience/internal/claudestatus"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// waitingHook is an answer hook run in this process for a PermissionRequest
// of a Claude session, as its agent runs one beside the dialog it opens.
type waitingHook struct {
	t      *testing.T
	log    *eventlog.Log
	rec    session.Record // the session once the hook waits
	req    string         // the request it waits on
	stdout bytes.Buffer
	done   chan error
	ended  bool // the hook returned
}

// startWaitingHook starts the hook for session id and returns once it
// waits for a decision. The session's record names this process as its
// agent and a status file of its own, as an earlier hook of an agent would
// have; a hook that finds its agent among its ancestors, as under a coding
// agent's tool, names that one and a status file under CLAUDE_CONFIG_DIR.
func startWaitingHook(t *testing.T, id string) *waitingHook {
	t.Helper()
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	config := t.TempDir()
	t.Setenv("CLAUDE_CONFIG_DIR", config)
	self := selfProcess(t)
	h := &waitingHook{t: t, log: eventlog.Open(t.TempDir()), done: make(chan error, 1)}
	store := session.Store{Dir: h.log.Dir}
	if err := store.Put(context.Background(), session.Record{
		Agent: proc.Claude, ID: id, Main: adapter.Working, Turn: "t1", LastHookAt: time.Now().Add(-time.Second),
		Host: session.Host{PID: self.PID, Start: self.Start, Role: proc.Terminal}, StatusFile: filepath.Join(config, "sessions", "self.json"),
	}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	setup, endSetup := context.WithCancel(ctx)
	ready := make(chan struct{})
	a := app{ctx: ctx, setup: setup, setupDone: func() { endSetup(); close(ready) }, log: h.log, stdout: &h.stdout,
		stdin: strings.NewReader(`{"session_id":"` + id + `","hook_event_name":"PermissionRequest","prompt_id":"t1","tool_name":"Bash","tool_input":{"command":"date"}}`)}
	go func() { h.done <- a.answerHook() }()
	t.Cleanup(func() {
		cancel()
		endSetup()
		if !h.ended {
			if err := h.returned(5 * time.Second); err != nil && !errors.Is(err, context.Canceled) {
				t.Error(err)
			}
		}
	})
	select {
	case <-ready:
	case err := <-h.done:
		t.Fatalf("setup failed: %v", err)
	case <-time.After(3 * time.Second):
		t.Fatal("setup did not finish")
	}
	rec, ok, err := store.Get(context.Background(), proc.Claude, id)
	if err != nil || !ok || len(rec.Requests) != 1 || rec.StatusFile == "" {
		t.Fatalf("session once the hook waits = %+v, %v, %v", rec, ok, err)
	}
	h.rec, h.req = rec, rec.Requests[0].ID
	return h
}

// status writes the session's status file as Claude Code does, with a
// change now.
func (h *waitingHook) status(sessionID, state string) {
	h.t.Helper()
	b, _ := json.Marshal(map[string]any{
		"sessionId": sessionID, "status": state, "statusUpdatedAt": time.Now().UnixMilli(),
		"updatedAt": time.Now().UnixMilli(), "procStart": h.rec.Host.Start, "waitingFor": nil,
	})
	if err := os.MkdirAll(filepath.Dir(h.rec.StatusFile), 0o700); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(h.rec.StatusFile, b, 0o600); err != nil {
		h.t.Fatal(err)
	}
}

// returned waits for the hook to return, and returns its error.
func (h *waitingHook) returned(within time.Duration) error {
	h.t.Helper()
	select {
	case err := <-h.done:
		h.ended = true
		return err
	case <-time.After(within):
		h.t.Fatalf("the answer hook still waits after %s", within)
	}
	return nil
}

func (h *waitingHook) session() session.Record {
	h.t.Helper()
	rec, ok, err := (session.Store{Dir: h.log.Dir}).Get(context.Background(), proc.Claude, h.rec.ID)
	if err != nil || !ok {
		h.t.Fatalf("session = %+v, %v, %v", rec, ok, err)
	}
	return rec
}

func (h *waitingHook) events() []eventlog.Event {
	h.t.Helper()
	events, err := h.log.Since(context.Background(), 0)
	if err != nil {
		h.t.Fatal(err)
	}
	return events
}

func selfProcess(t *testing.T) proc.Process {
	t.Helper()
	tb, err := proc.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	self, ok := tb.Get(os.Getpid())
	if !ok || self.Start == "" {
		t.Fatal("this process is not in its own process table")
	}
	return self
}

// Claude Code ends no answer hook when the person answers its dialog in the
// agent, but its status file then says busy, or idle once the turn is over:
// the hook closes its request with that, logged as Working or Idle, and
// leaves without printing anything.
func TestAnswerHookLeavesWhenItsDialogClosesInTheAgent(t *testing.T) {
	for _, c := range []struct {
		status, state, event string
	}{
		{claudestatus.Busy, adapter.Working, eventlog.Working},
		{claudestatus.Idle, adapter.Idle, eventlog.Idle},
	} {
		t.Run(c.status, func(t *testing.T) {
			h := startWaitingHook(t, "dialog-"+c.status)
			h.status(h.rec.ID, c.status)
			if err := h.returned(time.Second + dialogPoll); err != nil {
				t.Fatal(err)
			}
			if h.stdout.Len() != 0 {
				t.Fatalf("the hook printed %q", h.stdout.String())
			}
			rec := h.session()
			if len(rec.Requests) != 0 || rec.State() != c.state {
				t.Fatalf("session = %s, requests %+v; want %s", rec.State(), rec.Requests, c.state)
			}
			events := h.events()
			last := events[len(events)-1]
			if last.Event != c.event || last.State != c.state || len(last.Requests) != 0 {
				t.Fatalf("last event = %+v", last)
			}
			if p := answer.Probe(context.Background(), h.log.Dir, h.req); p != answer.Dead {
				t.Fatalf("the hook's socket = %v, want dead", p)
			}
			// What the person answered is not answered again through tmag.
			var stderr bytes.Buffer
			a := app{ctx: context.Background(), log: h.log, stdout: &bytes.Buffer{}, stderr: &stderr}
			if code := a.cmdAnswer([]string{h.rec.ID, h.req, "allow"}); code != ExitRefused ||
				!strings.Contains(stderr.String(), "refused (changed)") || !strings.Contains(stderr.String(), "\nnext: run tmag list and decide again\n") {
				t.Fatalf("answer after the dialog closed: %d %s", code, stderr.String())
			}
		})
	}
}

// While Claude Code's status says something waits on the person, or proves
// nothing of the session, the hook waits on, and a decision delivered
// through it is printed; the dialog closing after that changes nothing more.
func TestAnswerHookWaitsWhileItsDialogIsUp(t *testing.T) {
	h := startWaitingHook(t, "dialog-up")
	h.status(h.rec.ID, "waiting")
	time.Sleep(3 * dialogPoll)
	h.status("another-session", claudestatus.Busy)
	time.Sleep(3 * dialogPoll)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := answer.Show(ctx, h.log.Dir, h.req); err != nil {
		t.Fatalf("the hook left while its dialog was up: %v", err)
	}
	if rec := h.session(); len(rec.Requests) != 1 {
		t.Fatalf("the request closed while its dialog was up: %+v", rec.Requests)
	}
	if err := answer.Decide(ctx, h.log.Dir, h.req, answer.Decision{Behavior: answer.Allow}); err != nil {
		t.Fatal(err)
	}
	if err := h.returned(time.Second); err != nil {
		t.Fatal(err)
	}
	var out struct {
		HookSpecificOutput struct {
			Decision struct{ Behavior string }
		}
	}
	if err := json.Unmarshal(h.stdout.Bytes(), &out); err != nil || out.HookSpecificOutput.Decision.Behavior != answer.Allow {
		t.Fatalf("printed %q: %v", h.stdout.String(), err)
	}
	before := len(h.events())
	h.status(h.rec.ID, claudestatus.Busy)
	time.Sleep(3 * dialogPoll)
	if events := h.events(); len(events) != before {
		t.Fatalf("a hook that delivered a decision logged %+v", events[before:])
	}
}

// The hook leaves when its agent's process is gone, which ends no hook, and
// when its request closed elsewhere; neither is the dialog's answer, so it
// changes no session. An agent that exited is gone before its parent reaps
// it, where tmag reads the process to tell (Linux).
func TestDialogWatchLeavesWithoutItsAgentOrItsRequest(t *testing.T) {
	// agent runs a process for the agent of the session it returns, which
	// waits on a request of a hook.
	agent := func(t *testing.T) (*exec.Cmd, session.Record) {
		t.Helper()
		cmd := exec.Command("sleep", "60")
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
		tb, err := proc.Snapshot(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		host, ok := tb.Get(cmd.Process.Pid)
		if !ok || host.Start == "" {
			t.Fatal("the agent is not in the process table")
		}
		return cmd, session.Record{
			Agent: proc.Claude, ID: "watched", Main: adapter.Working, Turn: "t1",
			Host:       session.Host{PID: host.PID, Start: host.Start, Role: proc.Terminal},
			StatusFile: filepath.Join(t.TempDir(), "status.json"),
			Requests:   []session.Request{{ID: "r1", Prompt: adapter.Prompt{Tool: "Bash"}, Turn: "t1", Hook: true, Since: time.Now().UTC()}},
		}
	}
	watch := func(t *testing.T, a *app, waiting session.Record, stop func()) {
		t.Helper()
		store := a.store()
		if err := store.Put(context.Background(), waiting); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		done := make(chan error, 1)
		go func() { done <- a.watchDialog(ctx, waiting, "r1", time.Now()) }()
		time.Sleep(2 * dialogPoll)
		select {
		case err := <-done:
			t.Fatalf("the watch returned while the dialog was up: %v", err)
		default:
		}
		stop()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(time.Second + dialogPoll):
			t.Fatal("the watch did not return")
		}
		if events, err := a.log.Since(context.Background(), 0); err != nil || len(events) != 0 {
			t.Fatalf("events = %+v, %v", events, err)
		}
	}
	t.Run("request closed elsewhere", func(t *testing.T) {
		_, waiting := agent(t)
		a := &app{log: eventlog.Open(t.TempDir())}
		watch(t, a, waiting, func() {
			closed := waiting
			closed.Requests = nil
			if err := a.store().Put(context.Background(), closed); err != nil {
				t.Fatal(err)
			}
		})
	})
	// unchanged checks that the watch left the session as its agent left
	// it, its request open.
	unchanged := func(t *testing.T, a *app) {
		t.Helper()
		rec, ok, err := a.store().Get(context.Background(), proc.Claude, "watched")
		if err != nil || !ok || len(rec.Requests) != 1 {
			t.Fatalf("session = %+v, %v, %v", rec, ok, err)
		}
	}
	t.Run("agent gone", func(t *testing.T) {
		cmd, waiting := agent(t)
		a := &app{log: eventlog.Open(t.TempDir())}
		watch(t, a, waiting, func() {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		})
		unchanged(t, a)
	})
	t.Run("agent exited, its parent yet to reap it", func(t *testing.T) {
		if runtime.GOOS != "linux" {
			t.Skip("elsewhere proc.Gone asks kill(2), which still finds a process its parent has yet to reap")
		}
		cmd, waiting := agent(t)
		a := &app{log: eventlog.Open(t.TempDir())}
		watch(t, a, waiting, func() { _ = cmd.Process.Kill() })
		unchanged(t, a)
	})
}

// A panic in any of the hook's goroutines is a failure like another: the
// hook records it, prints nothing and exits 0.
func TestFailOpenReturnsAPanicAsAFailure(t *testing.T) {
	if err := failOpen(func() error { panic("broken") }); err == nil || !strings.Contains(err.Error(), "panic: broken") {
		t.Fatalf("a panic returned %v", err)
	}
	failure := errors.New("failure")
	if err := failOpen(func() error { return failure }); !errors.Is(err, failure) {
		t.Fatalf("a failure returned %v", err)
	}
}

// The answer hook leaves on its own terms ten seconds before Claude Code
// would end it: its window is tied to the PermissionRequest timeout its
// plugin gives it.
func TestAnswerWindowEndsBeforeThePluginTimeout(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "plugins", "claude", "tmag", "hooks", "hooks.json"))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Hooks map[string][]struct {
			Hooks []struct {
				Command string
				Timeout int
			}
		}
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	var timeouts []int
	for _, g := range doc.Hooks["PermissionRequest"] {
		for _, h := range g.Hooks {
			if h.Command == binpath.AnswerHookCommand(proc.Claude) {
				timeouts = append(timeouts, h.Timeout)
			}
		}
	}
	if len(timeouts) != 1 {
		t.Fatalf("the plugin runs the answer hook with timeouts %v", timeouts)
	}
	if margin := time.Duration(timeouts[0])*time.Second - answerWindow; margin != 10*time.Second {
		t.Fatalf("the plugin gives the answer hook %d s and it waits %s: %s before, want 10s", timeouts[0], answerWindow, margin)
	}
}
