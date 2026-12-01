package attach

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/sockettest"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

func TestCanceledDiscoveryCannotReconcileAbsence(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if w, err := Load(ctx); w != nil || !errors.Is(err, context.Canceled) {
		t.Fatalf("partial world=%v err=%v", w, err)
	}
	log := eventlog.Open(t.TempDir())
	store := session.Store{Dir: log.Dir}
	rec := session.Record{Agent: proc.Claude, ID: "preserve", Host: session.Host{PID: 123, Start: "known"}, Main: "idle"}
	if err := store.Put(context.Background(), rec); err != nil {
		t.Fatal(err)
	}
	if err := Reconcile(ctx, Env{Log: log, Store: store}, &World{Proc: proc.NewTable(nil)}); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled reconciliation lost context error: %v", err)
	}
	if _, ok, err := store.Get(context.Background(), rec.Agent, rec.ID); !ok || err != nil {
		t.Fatalf("canceled reconciliation removed session: ok=%v err=%v", ok, err)
	}
}

// A server that listens but does not list its panes, as one too slow to
// answer within its call's time does, is unlisted: the world proves nothing
// of its panes. A socket no server listens on any more is listed, with no
// pane: whatever ran there is gone.
func TestAServerThatDoesNotListItsPanesIsUnlisted(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir := sockettest.Dir(t)
	t.Setenv("TMUX_TMPDIR", dir)
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	sockets := filepath.Join(dir, fmt.Sprintf("tmux-%d", os.Getuid()))
	if err := os.Mkdir(sockets, 0o700); err != nil {
		t.Fatal(err)
	}
	// It takes connections and never answers, so a tmux client waits on it.
	hung, err := net.Listen("unix", filepath.Join(sockets, "hung"))
	if err != nil {
		t.Fatal(err)
	}
	defer hung.Close()
	// A server that ended without removing its socket leaves it so.
	ended, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(sockets, "ended"), Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ended.SetUnlinkOnClose(false)
	if err := ended.Close(); err != nil {
		t.Fatal(err)
	}
	w := &World{}
	if err := w.LoadPanes(context.Background()); err != nil {
		t.Fatal(err)
	}
	if w.Listed(tmux.ServerByName("hung").Socket) || !w.Listed(tmux.ServerByName("ended").Socket) || len(w.Panes) != 0 {
		t.Fatalf("panes %+v, unlisted %v", w.Panes, w.Unlisted)
	}
}

func TestUncertainProcessCannotEndSession(t *testing.T) {
	rec := session.Record{Agent: proc.Claude, ID: "preserve", Host: session.Host{PID: 123, Start: "known"}}
	w := &World{Proc: proc.NewTable([]proc.Process{{PID: 123, Uncertain: true}})}
	live, gone := Live(w, []session.Record{rec})
	if len(live) != 1 || len(gone) != 0 {
		t.Fatalf("incomplete process evidence ended session: live=%v gone=%v", live, gone)
	}
}

func TestIncompleteProcessTableCannotAuthorizeAnyExit(t *testing.T) {
	log := eventlog.Open(t.TempDir())
	store := session.Store{Dir: log.Dir}
	rec := session.Record{Agent: proc.Claude, ID: "preserve", Host: session.Host{PID: 456, Start: "known"}, Main: "idle"}
	if err := store.Put(context.Background(), rec); err != nil {
		t.Fatal(err)
	}
	w := &World{Proc: proc.NewTable([]proc.Process{{PID: 123, Uncertain: true}})}
	if err := Reconcile(context.Background(), Env{Log: log, Store: store}, w); err == nil {
		t.Fatal("incomplete process evidence accepted for reconciliation")
	}
	if _, ok, err := store.Get(context.Background(), rec.Agent, rec.ID); !ok || err != nil {
		t.Fatalf("incomplete discovery authorized an exit: ok=%v err=%v", ok, err)
	}
}
