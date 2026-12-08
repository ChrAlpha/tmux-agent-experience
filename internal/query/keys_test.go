package query

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// keys refuses any key but the named keys and the printable ASCII
// characters but space before it reads a pane, naming the characters as a
// range.
func TestKeysRefuseWhatTheyDoNotPress(t *testing.T) {
	// A key accepted would go on to load the world: keep its tmux discovery
	// off the developer's server.
	t.Setenv("TMUX", "")
	t.Setenv("TMUX_PANE", "")
	t.Setenv("TMUX_TMPDIR", t.TempDir())
	log := eventlog.Open(t.TempDir())
	screen := "20:" + strings.Repeat("0", 64)
	for _, k := range []string{" ", "rm", "é", "C-z", "\x01", "\x7f", ""} {
		_, err := Keys(context.Background(), log, "%3", screen, "", []string{"Enter", k})
		if !errors.Is(err, ErrKeys) || !strings.Contains(err.Error(), "or !-~") || strings.Contains(err.Error(), `"~"`) {
			t.Errorf("keys %q: %v", k, err)
		}
	}
}

// SettleScreen keeps to its time whatever a shot takes: it kills a shot
// still running then, and gives the last shot it took by then, or none; and
// none once a shot fails, as when the keys closed the pane.
func TestSettleScreenKeepsToItsTime(t *testing.T) {
	// A tmux whose shots of an unchanging screen answer at once until one
	// was taken, and then do what then says.
	dir := t.TempDir()
	taken, then := filepath.Join(dir, "taken"), filepath.Join(dir, "then")
	script := "#!/bin/sh\n[ -e '" + taken + "' ] && . '" + then + "'\n: > '" + taken + "'\nprintf 'screen\\n0,0 80,24\\n/w\\n'\n"
	if err := os.WriteFile(filepath.Join(dir, "tmux"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	next := func(do string) {
		t.Helper()
		if err := os.WriteFile(then, []byte(do+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	p := Pane{Server: filepath.Join(dir, "socket"), ID: "%1"}
	next("sleep 5")
	read, err := tmux.Server{Socket: p.Server}.Shot(context.Background(), p.ID, 20)
	if err != nil {
		t.Fatal(err)
	}
	screen := Screen(20, read)
	settle := func(fresh bool) (tmux.Shot, bool) {
		t.Helper()
		if fresh {
			if err := os.Remove(taken); err != nil {
				t.Fatal(err)
			}
		}
		began := time.Now()
		shot, lines, ok := SettleScreen(context.Background(), p, screen)
		if took := time.Since(began); took > 500*time.Millisecond {
			t.Fatalf("settled in %v", took)
		}
		if ok && lines != 20 {
			t.Errorf("lines %d", lines)
		}
		return shot, ok
	}
	if _, ok := settle(false); ok {
		t.Error("a shot that came too late was taken")
	}
	if shot, ok := settle(true); !ok || Screen(20, shot) != screen {
		t.Errorf("the last shot in time was not taken: %v %+v", ok, shot)
	}
	next("echo \"can't find pane: %1\" >&2; exit 1")
	if shot, ok := settle(true); ok {
		t.Errorf("a shot of a pane since closed was taken: %+v", shot)
	}
}
