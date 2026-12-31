package e2e

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
)

// screenOf is the digest of what pane shows, as read --lines --json gives
// it to the person.
func screenOf(t *testing.T, h *harness, pane string) string {
	t.Helper()
	r := h.tmag("", "read", pane, "--lines", "20", "--json")
	var doc struct {
		Screen string `json:"screen"`
	}
	if r.code != 0 || json.Unmarshal([]byte(strings.SplitN(r.out, "\n", 2)[0]), &doc) != nil || !strings.HasPrefix(doc.Screen, "20:") || len(doc.Screen) != 67 {
		t.Fatalf("read --json: %d %s", r.code, r.out)
	}
	return doc.Screen
}

// The person answers what tmag does not carry by typing into the pane, only
// while it shows the screen they read; no agent may, and the log keeps how
// much was typed, never what.
func TestThePersonTypesOnlyIntoTheScreenTheyRead(t *testing.T) {
	h := start(t)
	f := h.follow()
	out := filepath.Join(h.dir, "a")
	a := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_ANSWER": "1"}, filepath.Join(bin, "claude"))
	h.waitPane(a, "idle", "process")
	panes, outs := team(t, h, sidB)
	pane := h.target(a)

	ok(t, h.tmag("block", "send", sidA[:8]))
	h.waitSession(sidA, "blocked")
	if r := h.tmag("", "keys", pane, "--screen", "20:"+strings.Repeat("0", 64), "--text", "yes", "Enter"); r.code != 3 ||
		!strings.Contains(r.out, "refused (changed)") || !strings.Contains(r.out, "next: see what it shows now with tmag read "+pane+" --lines 40 --json") {
		t.Fatalf("keys for another screen: %d %s", r.code, r.out)
	}
	if buffers := h.tmux("list-buffers", "-F", "#{buffer_name}"); strings.Contains(buffers, "tmag-") {
		t.Fatalf("a refused paste left its text in a buffer: %q", buffers)
	}
	if r := h.tmag("", "keys", pane, "--screen", strings.Repeat("0", 64), "Enter"); r.code != 2 || !strings.Contains(r.out, "--screen takes the screen a read") {
		t.Fatalf("keys for no screen a read gave: %d %s", r.code, r.out)
	}
	if r := h.tmag("", "keys", pane, "--screen", screenOf(t, h, pane), "rm"); r.code != 2 || !strings.Contains(r.out, `"rm" is none of`) {
		t.Fatalf("a key tmag does not press: %d %s", r.code, r.out)
	}
	typed(t, h, panes[0], sidB, "tmag keys "+a+" --screen "+screenOf(t, h, pane)+" Enter")
	readEventually(t, outs[0], "refused (agent)", "next: only the person types into a pane")

	ok(t, h.tmag("", "keys", pane, "--screen", screenOf(t, h, pane), "--text", "yes", "Enter"))
	readEventually(t, out, "terminal:yes")
	h.waitSession(sidA, "idle")
	i := slices.IndexFunc(h.events(sidA), func(e eventlog.Event) bool { return e.Event == eventlog.Keys })
	if i < 0 {
		t.Fatalf("no Keys event: %+v", h.events(sidA))
	}
	if ev := h.events(sidA)[i]; ev.By != nil || ev.Keys != 1 || ev.Bytes != 3 || ev.Pane == nil || ev.Pane.ID != a {
		t.Fatalf("Keys event = %+v", ev)
	}
	f.agrees(h)
}

// read --lines --json gives the pane's size from the shot that names its
// screen, so a pane resized since the person read it shows another screen,
// even when its lines and its cursor read the same. A line the pane wrapped
// reads as one, which a reader wraps at the width to draw the pane, and the
// cursor counts the pane's rows.
func TestReadGivesThePaneSizeWithItsScreen(t *testing.T) {
	h := start(t)
	a := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA}, filepath.Join(bin, "claude"))
	h.eventually("the agent's screen", func() bool {
		return strings.Contains(h.tmux("capture-pane", "-p", "-t", a), "ready")
	})
	pane := h.target(a)
	read := func() (doc struct {
		Text, Cursor, Screen string
		Width, Height        int
	}) {
		t.Helper()
		r := h.tmag("", "read", pane, "--lines", "20", "--json")
		if r.code != 0 || json.Unmarshal([]byte(strings.SplitN(r.out, "\n", 2)[0]), &doc) != nil {
			t.Fatalf("read --json: %d %s", r.code, r.out)
		}
		return doc
	}
	before := read()
	if size := fmt.Sprintf("%d %d", before.Width, before.Height); size != h.tmux("display-message", "-p", "-t", a, "#{pane_width} #{pane_height}") {
		t.Fatalf("read gives the size %s", size)
	}
	// Narrower, the fake agent's short lines and its cursor stay as they were.
	h.tmux("resize-window", "-t", a, "-x", strconv.Itoa(before.Width-10))
	after := read()
	switch {
	case after.Width != before.Width-10 || after.Height != before.Height:
		t.Fatalf("resized from %dx%d, read gives %dx%d", before.Width, before.Height, after.Width, after.Height)
	case after.Text != before.Text || after.Cursor != before.Cursor:
		t.Fatalf("resized, the pane reads %q at %s, not %q at %s", after.Text, after.Cursor, before.Text, before.Cursor)
	}
	if r := h.tmag("", "keys", pane, "--screen", before.Screen, "Enter"); r.code != 3 || !strings.Contains(r.out, "refused (changed)") {
		t.Fatalf("keys for the screen before the resize: %d %s", r.code, r.out)
	}
	// Typed from the start of a row, ten characters past the pane's width
	// wrap to the next row, where the cursor follows them.
	var x, y int
	if _, err := fmt.Sscanf(after.Cursor, "%d,%d", &x, &y); err != nil || x != 0 {
		t.Fatalf("the cursor at %q, not at the start of a row", after.Cursor)
	}
	long := strings.Repeat("x", after.Width+10)
	h.tmux("send-keys", "-t", a, "-l", long)
	h.eventually("the line typed", func() bool { return strings.Count(read().Text, "x") == len(long) })
	switch typed := read(); {
	case !strings.Contains(typed.Text, long):
		t.Fatalf("a line the pane wrapped reads as %q", typed.Text)
	case typed.Cursor != fmt.Sprintf("10,%d", y+1):
		t.Fatalf("a line wrapped from row %d leaves the cursor at %s", y, typed.Cursor)
	}
}

// keys types a character as itself, ";" and "-" among them, and a named key
// as tmux's own send-keys presses it. With --json it gives the screen the
// keys made, as read --lines --json does, and the next keys types on it.
func TestKeysTypeCharactersAndNamedKeys(t *testing.T) {
	h := start(t)
	out := filepath.Join(h.dir, "a")
	a := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_OUT": out}, filepath.Join(bin, "claude"))
	h.eventually("the agent's screen", func() bool {
		return strings.Contains(h.tmux("capture-pane", "-p", "-t", a), "ready")
	})
	pane := h.target(a)
	keys := func(screen string, pressed ...string) (read struct{ Text, Screen string }) {
		t.Helper()
		r := h.tmag("", append([]string{"keys", pane, "--screen", screen, "--json"}, pressed...)...)
		var doc struct {
			Read *struct{ Text, Screen string }
		}
		if r.code != 0 || json.Unmarshal([]byte(strings.SplitN(r.out, "\n", 2)[0]), &doc) != nil || doc.Read == nil {
			t.Fatalf("keys --json %q: %d %s", pressed, r.code, r.out)
		}
		return *doc.Read
	}
	// The fake agent reads lines its terminal edits: C-u kills the line, C-w
	// its last word and BSpace its last character.
	before := screenOf(t, h, pane)
	read := keys(before, "x", "C-u", "a", ";", "-", `\`, "Space", "z", "z", "C-w", "b", "BSpace")
	if read.Screen == before || !strings.Contains(read.Text, `a;-\`) {
		t.Fatalf("keys --json read the screen %s as %q", read.Screen, read.Text)
	}
	keys(read.Screen, "'", `"`, "~", "Enter")
	readEventually(t, out, "a;-\\ '\"~\n")

	// The named keys reach the agent as the bytes tmux's own send-keys
	// presses for them, not as their names.
	named := []string{"Home", "End", "DC", "PPage", "NPage", "Up", "Down", "Left", "Right",
		"S-Left", "S-Right", "Tab", "BTab", "C-a", "C-e", "C-l", "Enter"}
	lines := func(n int) []string {
		t.Helper()
		var got []string
		h.eventually(fmt.Sprintf("%d lines read", n), func() bool {
			b, _ := os.ReadFile(out)
			got = strings.Split(strings.TrimSuffix(string(b), "\n"), "\n")
			return len(got) == n
		})
		return got
	}
	h.tmux(append([]string{"send-keys", "-t", a}, named...)...)
	lines(2)
	keys(screenOf(t, h, pane), named...)
	switch got := lines(3); {
	case got[2] != got[1]:
		t.Fatalf("keys typed %q where tmux's send-keys typed %q", got[2], got[1])
	case !strings.Contains(got[2], "\x1b[") || strings.Contains(got[2], "Home"):
		t.Fatalf("keys typed %q", got[2])
	}
}

// A pane whose agent shows no session yet, at a trust dialog say, takes the
// person's keys too.
func TestKeysReachAPaneWithoutASession(t *testing.T) {
	h := start(t)
	out := filepath.Join(h.dir, "a")
	a := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_OUT": out}, filepath.Join(bin, "claude"))
	h.waitPane(a, "", "")
	pane := h.target(a)
	ok(t, h.tmag("", "keys", pane, "--screen", screenOf(t, h, pane), "--text", "trust", "Enter"))
	readEventually(t, out, "trust")
}

// inspect says what an agent works on, by the title it set for its pane,
// past the glyph it draws its state with, and says nothing for a pane with
// tmux's own title or with the agent's own before any task: its name, or
// the name of the pane's directory.
func TestInspectShowsTheTitleAnAgentSet(t *testing.T) {
	h := start(t)
	a := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_HOOKS": "1", "FAKE_TITLE": "✳ Review the parser"}, filepath.Join(bin, "claude"))
	b := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidB, "FAKE_HOOKS": "1"}, filepath.Join(bin, "claude"))
	h.waitPane(a, "idle", "process")
	h.waitPane(b, "idle", "process")
	if r := h.tmag("", "inspect", sidA[:8]); r.code != 0 || !strings.Contains(r.out, "\ntitle: Review the parser\n") {
		t.Fatalf("inspect A: %d %s", r.code, r.out)
	}
	if r := h.tmag("", "inspect", sidA[:8], "--json"); r.code != 0 || !strings.Contains(r.out, `"title":"Review the parser"`) {
		t.Fatalf("inspect A --json: %d %s", r.code, r.out)
	}
	if r := h.tmag("", "inspect", sidB[:8]); r.code != 0 || strings.Contains(r.out, "title:") {
		t.Fatalf("inspect B: %d %s", r.code, r.out)
	}
	h.tmux("select-pane", "-t", b, "-T", "✳ Claude Code")
	if r := h.tmag("", "inspect", sidB[:8], "--json"); r.code != 0 || strings.Contains(r.out, `"title"`) {
		t.Fatalf("inspect B --json, titled as Claude Code is before a task: %d %s", r.code, r.out)
	}
	// The directory's name, alone as Codex's title is before its first
	// prompt at the top of its project, or after the π of an unnamed Pi
	// session or of an oh-my-pi session it has not titled yet.
	dir := filepath.Base(h.tmux("display-message", "-p", "-t", b, "#{pane_current_path}"))
	for _, name := range []string{dir, "π - " + dir, "π > " + dir} {
		h.tmux("select-pane", "-t", b, "-T", name)
		if r := h.tmag("", "inspect", sidB[:8], "--json"); r.code != 0 || strings.Contains(r.out, `"title"`) {
			t.Fatalf("inspect B --json, titled %q: %d %s", name, r.code, r.out)
		}
	}
	// A pane whose agent shows no session yet has the title it set.
	c := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidC, "FAKE_TITLE": "✳ Starting"}, filepath.Join(bin, "claude"))
	h.waitPane(c, "", "")
	if r := h.tmag("", "inspect", h.target(c)); r.code != 0 || !strings.Contains(r.out, "\ntitle: Starting\n") {
		t.Fatalf("inspect a pane without a session: %d %s", r.code, r.out)
	}
}

// Claude Code titles its pane with the session's task once its first prompt
// names one, and keeps that title: inspect reads it when asked, so it says
// what the session works on while a turn runs.
func TestInspectReadsTheTaskTitleAsTheAgentSetsIt(t *testing.T) {
	h := start(t)
	a := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_HOOKS": "1", "FAKE_TASK_TITLE": "1"}, filepath.Join(bin, "claude"))
	h.waitPane(a, "idle", "process")
	title := func() string { return h.tmux("display-message", "-p", "-t", a, "#{pane_title}") }
	if got := title(); got != "✳ Claude Code" {
		t.Fatalf("title before a task = %q", got)
	}
	// What the pane shows comes without a title while it names no task.
	read := func() map[string]any {
		r := h.tmag("", "read", h.target(a), "--lines", "5", "--json")
		var doc map[string]any
		if r.code != 0 || json.Unmarshal([]byte(r.out), &doc) != nil {
			t.Fatalf("read --lines --json: %d %s", r.code, r.out)
		}
		return doc
	}
	before := read()
	if _, ok := before["title"]; ok {
		t.Fatalf("read before a task: %v", before)
	}
	h.tmux("send-keys", "-t", a, "sleep while reviewing the parser", "Enter")
	h.waitSession(sidA, "working")
	h.eventually("the task's title", func() bool { return title() == "✳ sleep while reviewing the parser" })
	if r := h.tmag("", "inspect", sidA[:8], "--json"); r.code != 0 || !strings.Contains(r.out, `sleep while reviewing the parser"`) {
		t.Fatalf("inspect --json: %d %s", r.code, r.out)
	}
	// What the pane shows carries the task, without the glyph.
	working := read()
	if working["title"] != "sleep while reviewing the parser" {
		t.Fatalf("read while it works: %v", working)
	}
	// The title stays the session's task once idle, and through later prompts.
	h.tmux("send-keys", "-t", a, "/end", "Enter")
	h.waitSession(sidA, "idle")
	h.tmux("send-keys", "-t", a, "and the lexer", "Enter")
	lastReply(t, h, sidA, "and the lexer")
	if got := title(); got != "✳ sleep while reviewing the parser" {
		t.Fatalf("title after a later turn = %q", got)
	}
}
