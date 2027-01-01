package hook

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// A hook that changes nothing but contact records it at most every
// ContactInterval, without changing the state's age or logging an event.
func TestHookContactIsRecordedWithoutChangingStateAge(t *testing.T) {
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	root := t.TempDir()
	log := eventlog.Open(root)
	store := session.Store{Dir: root}
	since := time.Unix(10, 123).UTC()
	first := time.Unix(20, 456).UTC()
	rec := session.Record{Agent: "claude", ID: "thread", Main: "working", Turn: "turn", Since: since, LastHookAt: first,
		Calls: []adapter.Call{{ID: "call", Tool: "Bash"}}}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := store.Put(ctx, rec); err != nil {
		t.Fatal(err)
	}
	hook := func(at time.Time) {
		t.Helper()
		err := Run(ctx, Input{Agent: "claude", PID: 0, Log: log, Now: func() time.Time { return at },
			Payload: strings.NewReader(`{"session_id":"thread","hook_event_name":"PreToolUse","prompt_id":"turn","tool_name":"Bash","tool_use_id":"call"}`)})
		if err != nil {
			t.Fatal(err)
		}
	}
	hook(first.Add(ContactInterval / 2))
	if got, _, _ := store.Get(ctx, "claude", "thread"); !got.LastHookAt.Equal(first) {
		t.Fatalf("contact within the interval was written: %v", got.LastHookAt)
	}
	later := first.Add(2 * ContactInterval)
	hook(later)
	got, ok, err := store.Get(ctx, "claude", "thread")
	if err != nil || !ok || !got.LastHookAt.Equal(later) || !got.Since.Equal(since) || got.State() != "working" {
		t.Fatalf("contact changed state/age or was not saved: %+v %v", got, err)
	}
	if events, err := log.Since(ctx, 0); err != nil || len(events) != 0 {
		t.Fatalf("contact alone was logged: %+v %v", events, err)
	}
}

// A hook whose process table cannot be read still records the state, and
// leaves the host and inbox it had recorded alone.
func TestHookRecordsStateWithoutAProcessTable(t *testing.T) {
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	root := t.TempDir()
	log := eventlog.Open(root)
	store := session.Store{Dir: root}
	host := session.Host{PID: 123, Start: "s123", Role: proc.Service}
	inbox := &session.Inbox{Path: "/tmp/inbox.sock", PID: 123, Start: "s123"}
	rec := session.Record{Agent: proc.Claude, ID: "state-first", Main: adapter.Idle, Host: host, Inbox: inbox}
	if err := store.Put(context.Background(), rec); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	payload := `{"session_id":"state-first","hook_event_name":"UserPromptSubmit","prompt_id":"turn"}`
	unreadable := Sources{Lineage: func(context.Context, int) (*proc.Table, error) { return nil, errors.New("process table unreadable") }}
	if err := Run(ctx, Input{Agent: proc.Claude, Payload: strings.NewReader(payload), Log: log, PID: os.Getpid(), Sources: unreadable}); err != nil {
		t.Fatal(err)
	}
	got, ok, err := store.Get(context.Background(), proc.Claude, "state-first")
	if err != nil || !ok {
		t.Fatalf("record: %+v %v %v", got, ok, err)
	}
	if got.State() != adapter.Working || got.Host != host || !session.SameInbox(got.Inbox, inbox) {
		t.Fatalf("state=%s host=%+v inbox=%+v, want working, %+v, %+v", got.State(), got.Host, got.Inbox, host, inbox)
	}
	events, err := log.Since(context.Background(), 0)
	if err != nil || len(events) != 1 || events[0].Session != "state-first" || events[0].State != adapter.Working {
		t.Fatalf("events = %+v, %v", events, err)
	}
}

func TestHookFailureLogIsBoundedMetadataAndHonorsCancellation(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "hook.log")
	if err := os.WriteFile(path, bytes.Repeat([]byte("x"), maxErrLog), 0o600); err != nil {
		t.Fatal(err)
	}
	RecordError(context.Background(), root, "notify", errors.New("private command output/payload sentinel"))
	data, err := os.ReadFile(path)
	if err != nil || len(data) > maxErrLog || !bytes.Contains(data, []byte("notify failed")) || bytes.Contains(data, []byte("sentinel")) {
		t.Fatalf("not bounded metadata: bytes=%d err=%v", len(data), err)
	}
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	RecordError(canceled, root, "claude", errors.New("ignored"))
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(data, after) {
		t.Fatal("canceled logger wrote after its budget", err)
	}
}

func TestAgyCrossRootHooksCannotTakeALiveSession(t *testing.T) {
	ctx := t.Context()
	owner, err := proc.Lineage(ctx, os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	self, _ := owner.Get(os.Getpid())
	log := eventlog.Open(t.TempDir())
	store := session.Store{Dir: log.Dir}
	cur := session.Record{Agent: proc.Agy, ID: "a", Main: adapter.Working, Turn: "3", Host: session.Host{PID: self.PID, Start: self.Start, Role: proc.Terminal}}
	if err := store.Put(ctx, cur); err != nil {
		t.Fatal(err)
	}
	other := Sources{Lineage: func(context.Context, int) (*proc.Table, error) {
		return proc.NewTable([]proc.Process{{PID: 400, Comm: "agy", Start: "other"}, {PID: 500, PPID: 400, Comm: "tmag"}}), nil
	}}
	for _, event := range []string{"PreInvocation", "Stop"} {
		payload := `{"conversationId":"a","rootConversationId":"a","hookEventName":"` + event + `","initialNumSteps":7}`
		err := Run(ctx, Input{Agent: proc.Agy, Payload: strings.NewReader(payload), Log: log, PID: 500, Sources: other})
		got, ok, readErr := store.Get(ctx, proc.Agy, "a")
		if err == nil || readErr != nil || !ok || !cur.Same(got) {
			t.Fatalf("foreign %s changed the live conversation: %+v, %v, %v", event, got, err, readErr)
		}
	}
}

// A declared agent's session is the process that reported it: another
// process of the same program reports it only once that one is gone, and
// then keeps no inbox its hook does not name.
func TestADeclaredSessionStaysWithItsLiveHost(t *testing.T) {
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	me, err := proc.Lineage(ctx, os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	self, _ := me.Get(os.Getpid())
	root := t.TempDir()
	log := eventlog.Open(root)
	store := session.Store{Dir: root}
	// The other process: a gemini whose hook runs tmag, in no pane.
	table := func(context.Context, int) (*proc.Table, error) {
		return proc.NewTable([]proc.Process{{PID: 1, Comm: "init"}, {PID: 400, PPID: 1, Comm: "gemini", Start: "new"}, {PID: 500, PPID: 400, Comm: "tmag"}}), nil
	}
	other := Sources{
		Lineage:   table,
		Panes:     func(context.Context) ([]tmux.Pane, error) { return nil, nil },
		Processes: func(ctx context.Context) (*proc.Table, error) { return table(ctx, 0) },
	}
	hook := func(payload string) error {
		return Run(ctx, Input{Agent: "gemini", Payload: strings.NewReader(payload), Log: log, PID: 500, Sources: other})
	}
	for name, c := range map[string]struct {
		host session.Host
		live bool
	}{
		"live":  {session.Host{PID: self.PID, Start: self.Start, Role: proc.Terminal}, true},
		"ended": {session.Host{PID: 1 << 30, Start: "gone", Role: proc.Terminal}, false},
	} {
		id := "g-" + name
		inbox := &session.Inbox{Path: "/tmp/old.sock", PID: c.host.PID, Start: c.host.Start}
		rec := session.Record{Agent: "gemini", ID: id, Main: adapter.Working, Turn: "t1", Host: c.host, Inbox: inbox}
		if err := store.Put(ctx, rec); err != nil {
			t.Fatal(err)
		}
		err := hook(`{"session_id":"` + id + `","hook_event_name":"UserPromptSubmit","turn_id":"t2"}`)
		got, ok, _ := store.Get(ctx, "gemini", id)
		switch {
		case c.live && (err == nil || !ok || got.Host != c.host || got.Turn != "t1" || !session.SameInbox(got.Inbox, inbox)):
			t.Fatalf("%s: another process took the session: %v, %+v", name, err, got)
		case !c.live && (err != nil || !ok || got.Host.PID != 400 || got.Turn != "t2" || got.Inbox != nil):
			t.Fatalf("%s: the session did not move to the process that reports it: %v, %+v", name, err, got)
		}
		if c.live {
			if err := hook(`{"session_id":"` + id + `","hook_event_name":"SessionEnd"}`); err == nil {
				t.Fatalf("%s: another process ended the session", name)
			}
			if _, ok, _ := store.Get(ctx, "gemini", id); !ok {
				t.Fatalf("%s: the session ended", name)
			}
		}
	}
}
