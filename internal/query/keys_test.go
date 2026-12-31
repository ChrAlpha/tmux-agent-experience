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
	read, err := p.Shot(context.Background(), 20)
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

// Codex 0.180.0 pulses its bullet and ticks its clock while a question
// waits. Keep the rest of the shot, including what option is highlighted.
func TestCodexQueuedQuestionScreen(t *testing.T) {
	const working = " \x1b[2mWorking\x1b[0m \x1b[2m(59s • \x1b[0;1mesc\x1b[0;2m to interrupt)\n"
	const work = "\x1b[1m\x1b[38;2;128;128;128m•\x1b[0m" + working
	const queue = "\x1b[0m \n\x1b[2m• \x1b[0mQueued follow-up inputs\n"
	const prompt = "  ? 2 questions\n    \x1b[1mshift+←\x1b[0;2m to answer\n"
	const ask = "  Choose a color?\n  \x1b[1;7m› 1. Blue\x1b[0m\n    2. Green\n  \x1b[1mshift+→\x1b[0m main prompt\n"
	codex := Pane{Agent: "codex"}
	other := Pane{Agent: "claude"}
	tick := strings.NewReplacer("128;128;128", "242;242;242", "59s", "1m 00s").Replace(work)
	for _, footer := range []string{
		prompt, ask, strings.Replace(ask, "Choose a color?", "Rename Queued follow-up inputs?", 1),
	} {
		before, after := work+queue+footer, tick+queue+footer
		if codex.screen(before) != codex.screen(after) {
			t.Errorf("a ticking clock changed the question: %q", footer)
		}
		if other.screen(before) == other.screen(after) {
			t.Error("another agent's output was treated as Codex's clock")
		}
	}
	// tmux 3.2a, without true colour.
	const reset = "\x1b[39m\x1b[49m"
	const old = " \x1b[2mWorking\x1b[0m" + reset + " \x1b[2m(2s • \x1b[0;1m" + reset + "esc\x1b[0;2m" + reset + " to interrupt)\x1b[0m" + reset + "  \n" +
		"   \n\x1b[2m• \x1b[0m" + reset + "Queued follow-up inputs   \n  ? 2 questions\n    \x1b[1mshift+←\x1b[0;2m" + reset + " to answer\n"
	if codex.screen("•"+old) != codex.screen("\x1b[2m◦\x1b[0m"+reset+old) {
		t.Error("the pulsing bullet changed the question")
	}
	before := work + queue + ask
	for _, change := range [][2]string{
		{"128;128;128", "128;0;128"}, {"Blue", "Red"}, {"1;7m", "1m"},
		{"color", "shape"}, {"Working", "Stopping"}, {"esc", "tab"},
	} {
		if codex.screen(before) == codex.screen(strings.Replace(before, change[0], change[1], 1)) {
			t.Errorf("screen missed %q becoming %q", change[0], change[1])
		}
	}
	for _, rest := range []string{
		"", queue + "  pending message\n", ask, "other output\n" + queue + ask,
		strings.TrimSuffix(queue, "\n") + " here\n" + ask,
	} {
		if codex.screen(work+rest) == codex.screen(tick+rest) {
			t.Errorf("an unrelated clock was ignored: %q", rest)
		}
	}
}
