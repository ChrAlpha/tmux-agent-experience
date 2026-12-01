package query

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// A status file left by a Claude host that exited proves nothing: the
// snapshot leaves the dead session out, and no Idle event after it recreates
// the session for a follower.
func TestDeadHostDoesNotGetNativeIdle(t *testing.T) {
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	ctx := context.Background()
	log := eventlog.Open(t.TempDir())
	store := session.Store{Dir: log.Dir}
	status := filepath.Join(t.TempDir(), "status.json")
	now := time.Now()
	body, _ := json.Marshal(map[string]any{
		"sessionId": "dead-review", "procStart": "dead-start", "status": "idle", "statusUpdatedAt": now.UnixMilli(),
	})
	if err := os.WriteFile(status, body, 0o600); err != nil {
		t.Fatal(err)
	}
	rec := session.Record{
		Agent: "claude", ID: "dead-review", Main: adapter.Working,
		Host:       session.Host{PID: 2147483647, Start: "dead-start"},
		LastHookAt: now.Add(-time.Second), StatusFile: status,
	}
	if err := store.Put(ctx, rec); err != nil {
		t.Fatal(err)
	}
	snap, err := TakeSnapshot(ctx, log)
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Sessions) != 0 {
		t.Fatalf("snapshot holds a dead host: %+v", snap.Sessions)
	}
	events, err := log.Since(ctx, snap.Seq)
	if err != nil {
		t.Fatal(err)
	}
	for _, ev := range events {
		if ev.Session == rec.ID {
			t.Fatalf("a dead host got an event after the snapshot: %+v", ev)
		}
	}
}

// A snapshot shows a blocked session whose dialog the agent's status shows
// closed as it is: the request closed and the turn working, with the Working
// event after the snapshot's seq for a follower to apply.
func TestSnapshotClosesADialogTheAgentShowsClosed(t *testing.T) {
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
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
	now := time.Now()
	body, _ := json.Marshal(map[string]any{
		"sessionId": "answered", "procStart": self.Start, "status": "busy", "statusUpdatedAt": now.UnixMilli(),
	})
	if err := os.WriteFile(status, body, 0o600); err != nil {
		t.Fatal(err)
	}
	rec := session.Record{
		Agent: "claude", ID: "answered", Main: adapter.Working, Turn: "t1",
		Host:       session.Host{PID: self.PID, Start: self.Start, Role: proc.Terminal},
		LastHookAt: now.Add(-time.Second), StatusFile: status,
		Requests: []session.Request{{ID: "r1", Prompt: adapter.Prompt{Tool: "Bash"}, Turn: "t1", Since: now.UTC()}},
	}
	if err := store.Put(ctx, rec); err != nil {
		t.Fatal(err)
	}
	snap, err := TakeSnapshot(ctx, log)
	if err != nil {
		t.Fatal(err)
	}
	s, ok := snap.Session("claude", "answered")
	if !ok || s.State != adapter.Working || len(s.Requests) != 0 {
		t.Fatalf("snapshot = %+v", snap.Sessions)
	}
	events, err := log.Since(ctx, snap.Seq)
	if err != nil || len(events) != 1 || events[0].Event != eventlog.Working || events[0].State != adapter.Working {
		t.Fatalf("events after the snapshot = %+v, %v", events, err)
	}
}
