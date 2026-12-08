package tmux

import (
	"slices"
	"strings"
	"testing"
)

// tmux ends a command at an argument that ends in ";": an argument that only
// ends in it keeps it, and ";" alone still separates commands.
func TestLiteralArgs(t *testing.T) {
	got := literalArgs([]string{"new-window", "-c", "/tmp/d;", ";", "display", "a;b", `x\;`, ";;"})
	want := []string{"new-window", "-c", `/tmp/d\;`, ";", "display", "a;b", `x\\;`, `;\;`}
	if !slices.Equal(got, want) {
		t.Fatalf("literalArgs = %q, want %q", got, want)
	}
}

// Type pastes first, then presses each run of characters by their hex codes
// and each run of named keys after "--", all in one command: ";" and "-"
// reach the pane as characters, never as tmux's separator or an option.
func TestTypeSendsCharactersByTheirCodes(t *testing.T) {
	for _, c := range []struct {
		buf  string
		keys []string
		want []string
	}{
		{"b", []string{";", "-", "a", "Down", "Enter", `\`, "Home"}, []string{
			"paste-buffer", "-p", "-d", "-b", "b", "-t", "%3",
			";", "send-keys", "-t", "%3", "-H", "3b", "2d", "61",
			";", "send-keys", "-t", "%3", "--", "Down", "Enter",
			";", "send-keys", "-t", "%3", "-H", "5c",
			";", "send-keys", "-t", "%3", "--", "Home",
		}},
		{"", []string{"y"}, []string{"send-keys", "-t", "%3", "-H", "79"}},
		{"b", nil, []string{"paste-buffer", "-p", "-d", "-b", "b", "-t", "%3"}},
		{"", nil, nil},
	} {
		got := typeArgs("%3", c.buf, c.keys)
		if !slices.Equal(got, c.want) {
			t.Errorf("typeArgs(%q, %q) = %q, want %q", c.buf, c.keys, got, c.want)
		}
		if !slices.Equal(literalArgs(got), got) {
			t.Errorf("typeArgs(%q, %q) = %q holds an argument tmux reads as the end of a command", c.buf, c.keys, got)
		}
	}
}

// A pane says whether its program ended, which tmux keeps the pane after
// while remain-on-exit is on, and the status it exited with when tmux gives
// one: none while it runs, nor for a program a signal ended.
func TestAPaneSaysWhetherItsProgramEnded(t *testing.T) {
	s := Server{Socket: "/tmp/tmux-1000/default"}
	line := func(dead, status string) string {
		f := []string{"%8", "4242", "claude", "/src", "main", "1", "0", "/dev/pts/3", "0", "claude", dead, status}
		return strings.Join(append(append(f, make([]string, len(OptionKeys))...), "title"), sep)
	}
	if got, want := len(strings.Split(PaneFormat, sep)), len(strings.Split(line("0", ""), sep)); got != want {
		t.Fatalf("PaneFormat prints %d fields, ParsePane reads %d", got, want)
	}
	for _, c := range []struct {
		dead, status string
		want         bool
	}{{"0", "", false}, {"1", "3", true}, {"1", "0", true}, {"1", "", true}} {
		p, ok := s.ParsePane(line(c.dead, c.status))
		if !ok || p.ID != "%8" || p.WindowName != "claude" || p.Title != "title" || p.Dead != c.want || p.DeadStatus != c.status {
			t.Errorf("pane_dead %q, pane_dead_status %q: %+v (%v)", c.dead, c.status, p, ok)
		}
	}
}
