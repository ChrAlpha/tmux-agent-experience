package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
)

// startable gives the windows tmag start opens in the private server env
// for the fake agent they run and the session it shows.
func startable(h *harness, env map[string]string) {
	env["TMAG_BIN"] = filepath.Join(bin, "tmag")
	for k, v := range env {
		h.tmux("set-environment", "-g", k, v)
	}
}

// withAgents gives the test a PATH on which, of the agents, only the fakes
// named are: theirs alone in a directory of its own, then the directories
// of PATH that hold no program of an agent's name. Windows opened from the
// test, and those their tmag opens, get it too. A computer whose agents
// share a directory with a program the test runs cannot give it one.
func withAgents(t *testing.T, names ...string) {
	t.Helper()
	dir := t.TempDir()
	for _, name := range names {
		if err := os.Link(filepath.Join(bin, name), filepath.Join(dir, name)); err != nil {
			t.Fatal(err)
		}
	}
	path := []string{dir}
	for _, d := range filepath.SplitList(os.Getenv("PATH")) {
		if !slices.ContainsFunc(proc.Agents, func(agent string) bool {
			info, err := os.Stat(filepath.Join(d, agent))
			return err == nil && !info.IsDir() && info.Mode()&0o111 != 0
		}) {
			path = append(path, d)
		}
	}
	t.Setenv("PATH", strings.Join(path, string(os.PathListSeparator)))
	for _, program := range []string{"tmux", "sh", "git"} {
		if _, err := exec.LookPath(program); err != nil {
			t.Skipf("%s shares a directory with an agent's program", program)
		}
	}
}

// person runs script with sh in a pane of its own, as a person at a shell
// would, and returns the file its output and exit status go to.
func person(h *harness, script string, args ...string) string {
	out := filepath.Join(h.dir, "person-"+strings.ReplaceAll(h.t.Name(), "/", "-"))
	h.spawn(h.dir, map[string]string{"OUT": out}, append([]string{"/bin/sh", "-c", script + `; echo "exit $?" >>"$OUT"; exec sleep 600`, "sh"}, args...)...)
	return out
}

// startEvent is the Start event of a session.
func startEvent(t *testing.T, h *harness, sid string) eventlog.Event {
	t.Helper()
	events := h.events(sid)
	i := slices.IndexFunc(events, func(e eventlog.Event) bool { return e.Event == eventlog.Start })
	if i < 0 {
		t.Fatalf("no Start event for %s: %+v", sid, events)
	}
	return events[i]
}

// An agent starts a peer in a window beside its own and asks it: the peer
// owes the answer, and the Start event says who started it.
func TestAnAgentStartsAPeerAndAsksIt(t *testing.T) {
	h := start(t)
	f := h.follow()
	panes, outs := team(t, h, sidA)
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1", "FAKE_INBOX": "1", "FAKE_TURN_MS": "500", "FAKE_OUT": filepath.Join(h.dir, "c")})

	typed(t, h, panes[0], sidA, "tmag start claude --reply --timeout 20s -- review the parser")
	readEventually(t, outs[0], "tool 0 started claude "+sidC[:8]+" in %", "sent to "+sidC[:8]+" (inbox)")
	h.waitSession(sidC, "idle")
	got := owes(t, h, sidC)
	if len(got) != 1 || got[0].Kind != eventlog.OweReply || got[0].To.Session != sidA {
		t.Fatalf("the started peer owes %+v", got)
	}
	ev := startEvent(t, h, sidC)
	starter := eventlog.Actor{Agent: "claude", Session: sidA}
	if ev.By == nil || ev.By.Session != sidA || ev.Pane == nil || ev.Cwd != resolved(t, h.dir) || ev.Template != "" || ev.State != "" {
		t.Fatalf("Start event = %+v", ev)
	}
	// The StartedBy event after it reports the session with its starter.
	if !slices.ContainsFunc(h.events(sidC), func(e eventlog.Event) bool {
		return e.Event == eventlog.StartedBy && e.Seq > ev.Seq && e.State != "" && e.StartedBy != nil && *e.StartedBy == starter
	}) {
		t.Fatalf("no StartedBy event reports the starter after the Start: %+v", h.events(sidC))
	}
	if s, _ := h.sessionOf(sidC); len(s.Panes) != 1 || s.Panes[0].ID != ev.Pane.ID || s.StartedBy == nil || *s.StartedBy != starter {
		t.Fatalf("the started session shows in %+v, started by %+v; Start names %+v", s.Panes, s.StartedBy, ev.Pane)
	}
	lastReply(t, h, sidC, "review the parser")
	f.agrees(h)
}

// A person starts the agent a template runs, in a worktree of its own, and
// prompts it as send does; what a start may run is the person's alone.
func TestAPersonStartsATemplateInAWorktree(t *testing.T) {
	h := start(t)
	f := h.follow()
	repo := filepath.Join(h.dir, "repo")
	for _, args := range [][]string{
		{"init", "-q", repo},
		{"-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"},
	} {
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	h.tmux("set-option", "-g", "@tmag-start-fake", filepath.Join(bin, "claude"))
	h.tmux("set-option", "-g", "@tmag-start-shell", "/bin/sh -i")
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1", "FAKE_TURN_MS": "500", "FAKE_OUT": filepath.Join(h.dir, "c")})

	out := person(h, `t="$TMAG_BIN"
"$t" start Bad >"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start unset >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start shell >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start fake --wait >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start fake --dir "$1" --worktree feat/x hello >>"$OUT" 2>&1`, repo)
	readEventually(t, out,
		"tmag start: usage: a template is named by lowercase letters, digits, - and _\nexit 2",
		"tmag start: usage: no @tmag-start-unset is set on this tmux server\nexit 2",
		"tmag start: usage: @tmag-start-shell runs /bin/sh, which is none of claude, codex, pi, omp\nexit 2",
		"tmag start: --wait and --reply ask about a prompt: give one, or - for stdin\nexit 2",
		"started claude "+sidC[:8]+" in %", "sent to "+sidC[:8]+" (pane)", "exit 0")
	tree := resolved(t, filepath.Join(repo, ".worktrees", "feat", "x"))
	if b, err := exec.Command("git", "-C", tree, "rev-parse", "--abbrev-ref", "HEAD").Output(); err != nil || strings.TrimSpace(string(b)) != "feat/x" {
		t.Fatalf("worktree %s on %q: %v", tree, b, err)
	}
	if s := h.waitSession(sidC, "idle"); s.Cwd != tree {
		t.Fatalf("the started session runs in %s, not its worktree", s.Cwd)
	}
	if ev := startEvent(t, h, sidC); ev.By != nil || ev.StartedBy != nil || ev.Template != "fake" || ev.Cwd != tree {
		t.Fatalf("Start event = %+v", ev)
	}
	if slices.ContainsFunc(h.events(sidC), func(e eventlog.Event) bool { return e.Event == eventlog.StartedBy }) {
		t.Fatal("a person's start reports a starter")
	}
	if s, _ := h.sessionOf(sidC); s.StartedBy != nil {
		t.Fatalf("a person's start names %+v as the starter", s.StartedBy)
	}
	lastReply(t, h, sidC, "hello")
	if got := owes(t, h, sidC); got != nil {
		t.Fatalf("a person's prompt is owed %+v", got)
	}
	f.agrees(h)
}

// A start names the window it opens, so the person and the agent that
// started it tell many peers apart, and the agent addresses one by name; a
// name that would not address one window is refused before a window opens.
func TestAStartNamesItsWindow(t *testing.T) {
	h := start(t)
	f := h.follow()
	panes, outs := team(t, h, sidA)
	outC := filepath.Join(h.dir, "c")
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1", "FAKE_INBOX": "1", "FAKE_TURN_MS": "500", "FAKE_OUT": outC})

	typed(t, h, panes[0], sidA, "tmag start claude --name rev-1 --reply --timeout 20s --json -- stand by")
	// The start's own result is the session as recorded, its starter too.
	readEventually(t, outs[0], `"id":"`+sidC+`"`, `"started_by":{"agent":"claude","session":"`+sidA+`"}`)
	s := h.waitSession(sidC, "idle")
	if len(s.Panes) != 1 {
		t.Fatalf("the started session shows in %+v", s.Panes)
	}
	if r := h.tmag("", "list", "--json"); !strings.Contains(r.out, `"id":"`+s.Panes[0].ID+`","target":"main:`) || !strings.Contains(r.out, `"window":"rev-1"`) {
		t.Fatalf("list --json does not name the started agent's window: %s", r.out)
	}
	// After a turn of the agent's, so tmux would have renamed it by now.
	if got := h.tmux("display-message", "-p", "-t", s.Panes[0].ID, "#{window_name}"); got != "rev-1" {
		t.Fatalf("the started agent's window is named %q", got)
	}
	windows := func() int { return strings.Count(h.tmux("list-windows", "-a", "-F", "#{window_id}"), "@") }
	before := windows()
	for name, why := range map[string]string{
		"rev-1":  "usage: a window of tmux session main is named rev-1 already, and a name names one window",
		"7":      "usage: a window is named by up to 32 letters, digits, - and _, starting with a letter or digit, and not only by 0-9, a-f and -, which a session id is made of",
		"beef-1": "usage: a window is named by up to 32 letters",
		"a.b":    "usage: a window is named by up to 32 letters",
		"-x":     "usage: a window is named by up to 32 letters",
		"":       "--name names the window: give a name, or leave --name out",
	} {
		typed(t, h, panes[0], sidA, "tmag start claude --name="+name+" -- hi")
		readEventually(t, outs[0], "tool 2 tmag start: "+why)
	}
	if got := windows(); got != before {
		t.Fatalf("refused starts opened %d windows", got-before)
	}
	typed(t, h, panes[0], sidA, "tmag send rev-1 -- hello there")
	readEventually(t, outs[0], "tool 0 sent to "+sidC[:8])
	lastReply(t, h, sidC, "hello there")
	f.agrees(h)
}

// Starts at once under one name open one window: tmux decides that no window
// has the name and opens it in one command, and the others are refused.
func TestStartsAtOnceTakeANameOnce(t *testing.T) {
	h := start(t)
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1"})
	out := person(h, `for i in 1 2 3 4 5 6 7 8; do "$TMAG_BIN" start claude --name same --timeout 10s >"$OUT.$i" 2>&1 & done; wait`)
	readEventually(t, out, "exit 0")
	named := 0
	for _, name := range strings.Split(h.tmux("list-windows", "-a", "-F", "#{window_name}"), "\n") {
		if name == "same" {
			named++
		}
	}
	refused := 0
	for i := 1; i <= 8; i++ {
		b, _ := os.ReadFile(out + "." + strconv.Itoa(i))
		if strings.Contains(string(b), "usage: a window of tmux session main is named same already") {
			refused++
		}
	}
	if named != 1 || refused != 7 {
		t.Fatalf("8 starts at once under one name opened %d windows of it, and %d were refused", named, refused)
	}
}

// A session's starter is the first proven agent session whose start of it
// records itself: a person's start records none and leaves the place, a
// session a template resumes takes it as one that never ran does, and a
// later start never replaces it, its own result naming the one recorded.
func TestTheFirstAgentStartToRecordItselfIsTheStarter(t *testing.T) {
	h := start(t)
	f := h.follow()
	panes, outs := team(t, h, sidA, sidB)
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1", "FAKE_TURN_MS": "300"})
	out := person(h, `"$TMAG_BIN" start claude --timeout 20s >"$OUT" 2>&1`)
	readEventually(t, out, "started claude "+sidC[:8], "exit 0")
	if s := h.waitSession(sidC, "idle"); s.StartedBy != nil {
		t.Fatalf("a person's start names %+v as the starter", s.StartedBy)
	}
	typed(t, h, panes[0], sidA, "tmag start claude --timeout 20s")
	readEventually(t, outs[0], "tool 0 started claude "+sidC[:8]+" in %")
	typed(t, h, panes[1], sidB, "tmag start claude --timeout 20s --json")
	readEventually(t, outs[1], `"id":"`+sidC+`"`, `"started_by":{"agent":"claude","session":"`+sidA+`"}`)
	if s, _ := h.sessionOf(sidC); s.StartedBy == nil || s.StartedBy.Session != sidA {
		t.Fatalf("after the agents' starts, %s names %+v as its starter", sidC[:8], s.StartedBy)
	}
	f.agrees(h)
}

// An agent whose pane shows no session in time is left in its window, and
// tmag says where to look.
func TestAStartThatShowsNoSessionLeavesItsWindow(t *testing.T) {
	h := start(t)
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_OUT": filepath.Join(h.dir, "c")})
	out := person(h, `"$TMAG_BIN" start claude --timeout 2s --json >"$OUT" 2>&1`)
	readEventually(t, out, "which shows no session tmag can prove yet", `"pane":{"server":"`, `"id":"%`, "next: its window stays: see what holds it with tmag read %", "exit 4")
	panes := h.tmux("list-panes", "-a", "-F", "#{pane_current_command}")
	if strings.Count(panes, "claude") != 1 {
		t.Fatalf("the started agent's window is gone: %q", panes)
	}
}

// A tmux server that listens but does not list its panes in time proves
// nothing of them: a start from one of its panes opens nothing and says so,
// rather than that it runs in no pane; one whose window opened waits on for
// its session and ends as the timeout it is, with its pane, never as a
// window that closed; and a wait on that pane, a read of it and keys for it
// say neither that it is gone nor that no agent runs there.
func TestAServerThatDoesNotListItsPanesProvesNoPaneGone(t *testing.T) {
	h := start(t)
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_OUT": filepath.Join(h.dir, "c")})
	// The tmux of the person's tmag, first on its PATH: while slow exists,
	// it lists panes only after tmag stopped waiting for it, and a window it
	// opens makes slow.
	real, err := exec.LookPath("tmux")
	if err != nil {
		t.Fatal(err)
	}
	wrapper, slow := t.TempDir(), filepath.Join(h.dir, "slow")
	script := fmt.Sprintf(`#!/bin/sh
case " $* " in
*" new-window "*) %[1]q "$@"; s=$?; : >%[2]q; exit $s ;;
*" list-panes "*) [ -e %[2]q ] && sleep 5 ;;
esac
exec %[1]q "$@"
`, real, slow)
	if err := os.WriteFile(filepath.Join(wrapper, "tmux"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(slow, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	windows := func() int { return len(strings.Split(h.tmux("list-windows", "-a"), "\n")) }
	before := windows()
	own := filepath.Join(h.dir, "own")
	person(h, `PATH="$1:$PATH" "$TMAG_BIN" start claude >"$2" 2>&1; echo "exit $?" >>"$2"`, wrapper, own)
	readEventually(t, own, "tmag start: the pane tmag runs in: its tmux server did not list its panes\n"+
		"next: nothing was done: run the same tmag start again\nexit 1")
	if got := windows(); got != before+1 {
		t.Fatalf("a start that did not find its own pane opened %d windows beside the person's", got-before-1)
	}

	if err := os.Remove(slow); err != nil {
		t.Fatal(err)
	}
	opened := filepath.Join(h.dir, "opened")
	person(h, `PATH="$1:$PATH" "$TMAG_BIN" start claude --timeout 6s --json >"$2" 2>&1; echo "exit $?" >>"$2"`, wrapper, opened)
	readEventually(t, opened, "which shows no session tmag can prove yet", "next: its window stays: see what holds it with tmag read %", "exit 4")
	b, _ := os.ReadFile(opened)
	var doc struct {
		Pane eventlog.PaneRef `json:"pane"`
	}
	if err := json.Unmarshal([]byte(strings.SplitN(string(b), "\n", 2)[0]), &doc); err != nil || doc.Pane.ID == "" {
		t.Fatalf("the start names no pane: %v\n%s", err, b)
	}
	pane := doc.Pane.ID
	if got := h.tmux("list-panes", "-a", "-F", "#{pane_id} #{pane_current_command}"); !strings.Contains(got, pane+" claude") {
		t.Fatalf("the agent's window is gone: %s", got)
	}

	checks := filepath.Join(h.dir, "checks")
	person(h, `t="$TMAG_BIN"; PATH="$1:$PATH"
"$t" wait "$3" --timeout 3s >"$2" 2>&1; echo "exit $?" >>"$2"
"$t" read "$3" --lines 5 --json >>"$2" 2>&1; echo "exit $?" >>"$2"
"$t" keys "$3" --screen 5:`+strings.Repeat("0", 64)+` Enter --json >>"$2" 2>&1; echo "exit $?" >>"$2"`, wrapper, checks, pane)
	readEventually(t, checks, "tmag wait: timed out after 3s: "+pane+" shows no session tmag can prove\n", "exit 4\n")
	for _, cmd := range []string{"read", "keys"} {
		readEventually(t, checks, `{"error":{"code":"error","message":"pane `+pane+`: its tmux server did not list its panes"},"schema":"tmag/v2"}`+"\n"+
			"tmag "+cmd+": pane "+pane+": its tmux server did not list its panes\n"+
			"next: nothing was done: run the same tmag "+cmd+" again\nexit 1\n")
	}
}

// Codex shows its session only from its first prompt: tmag gives it one of
// its own with its command, then, once that prompt's turn ended, its task
// through send, which it may answer at once, as the ask it owes is opened
// with the task. Its pane may show its session before that turn starts.
func TestCodexStartsOnAFirstPromptOfTmagsThenTakesItsTask(t *testing.T) {
	h := start(t)
	f := h.follow()
	panes, outs := team(t, h, sidA)
	outC := filepath.Join(h.dir, "c")
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1", "FAKE_TURN_MS": "500", "FAKE_FIRST_MS": "1500", "FAKE_OUT": outC})

	typed(t, h, panes[0], sidA, "tmag start codex --reply --timeout 20s -- tmag reply "+sidA+" at once")
	readEventually(t, outs[0], "tool 0 started codex "+sidC[:8]+" in %", "sent to "+sidC[:8]+" (pane)")
	readEventually(t, outC, "tmag started you in this tmux window. Reply ready, and wait for the next prompt.",
		"[tmag] From claude "+sidA+", another agent. When done, send your answer on stdin to: tmag reply "+sidA+" -\ntmag reply "+sidA+" at once",
		"tool 0 replied to "+sidA[:8])
	if b, _ := os.ReadFile(outC); strings.Index(string(b), "[tmag] From") < strings.Index(string(b), "tmag started you") {
		t.Fatalf("Codex took its task before tmag's first prompt:\n%s", b)
	}
	h.waitSession(sidC, "idle")
	if got := owes(t, h, sidC); got != nil {
		t.Fatalf("Codex still owes %+v after its reply", got)
	}
	// The reply reaches A through its inbox, while its start's turn still
	// runs or, on a slower machine, once it has ended and the reply starts a
	// turn of its own.
	readEventually(t, outs[0], "inbox codex "+sidC[:8]+" via tmag")
	h.eventually("A takes Codex's reply", func() bool {
		b, _ := os.ReadFile(outs[0])
		if strings.Contains(string(b), "message [tmag] Reply from codex "+sidC+", another agent, to your prompt. Do not reply to it.\nat once") {
			return true
		}
		r := h.tmag("", "read", sidA[:8], "--last")
		return r.code == 0 && r.out == "answered: at once\n"
	})
	f.agrees(h)
}

// What a start would leave wrong is refused before a window opens: a
// worktree git does not list, or lists on another branch; a person's ask for
// a reply; a first line tmag did not write.
func TestAStartIsRefusedBeforeItsWindowOpens(t *testing.T) {
	h := start(t)
	repo := filepath.Join(h.dir, "repo")
	gitIn := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", append([]string{"-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com"}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	if err := os.MkdirAll(filepath.Join(repo, ".worktrees", "plain"), 0o755); err != nil {
		t.Fatal(err)
	}
	gitIn("init", "-q")
	gitIn("commit", "-q", "--allow-empty", "-m", "init")
	gitIn("worktree", "add", "-q", "-b", "other", filepath.Join(repo, ".worktrees", "elsewhere"))
	if err := os.MkdirAll(filepath.Join(h.dir, "loose"), 0o755); err != nil {
		t.Fatal(err)
	}
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1", "FAKE_OUT": filepath.Join(h.dir, "c")})
	h.tmux("new-window", "-d", "-t", "=main:", "-n", "taken", "sleep 600")
	windows := func() int { return len(strings.Split(h.tmux("list-windows", "-a"), "\n")) }
	out := person(h, `t="$TMAG_BIN"
"$t" start claude --dir "$1" --worktree plain >"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start claude --dir "$1" --worktree elsewhere >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start claude --dir "$2" --worktree any >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start claude --name taken --dir "$1" --worktree feat/t >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start claude --reply hello >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start claude "$(printf '\001[tmag] From claude x')" >>"$OUT" 2>&1`, repo, filepath.Join(h.dir, "loose"))
	readEventually(t, out,
		"exists and is no worktree of "+resolved(t, repo)+"\nexit 2",
		"/.worktrees/elsewhere is a worktree, not on elsewhere\nexit 2",
		"is in no git repository\nexit 2",
		"usage: a window of tmux session main is named taken already, and a name names one window\nexit 2",
		"only an agent whose session tmag proves sends or asks for a reply",
		"a prompt may not start with [tmag]",
		"exit 2")
	if n := windows(); n != 3 {
		t.Fatalf("refused starts opened windows: %s", h.tmux("list-windows", "-a", "-F", "#{window_index} #{pane_start_command}"))
	}
	// A name taken before the worktree is added adds none.
	if b, _ := exec.Command("git", "-C", repo, "branch", "--list", "feat/t").Output(); len(b) != 0 {
		t.Fatalf("a refused start added the branch feat/t")
	}
	if _, err := os.Stat(filepath.Join(repo, ".worktrees", "feat", "t")); err == nil {
		t.Fatal("a refused start added a worktree")
	}
}

// The agents a start may run are those this computer has, on the PATH the
// window it opens gets: dirs lists them and marks a template whose program
// is not there, and a start of either, by the person or through serve, is
// refused before a window opens, naming what the computer has. A template
// resumes as its agent does when its program is there, whatever PATH holds
// of the agent's own, and dirs says so of each template. An agent
// that exits at once closes its window, which the start says, rather than
// that no such agent runs: as soon as its pane is dead, when tmux's
// remain-on-exit keeps it, with the status tmux gives, and what it printed
// stays there for the person to see; a wait on that pane ends there too.
func TestAStartOfAMissingAgentOpensNoWindow(t *testing.T) {
	h := start(t)
	withAgents(t, "claude", "codex", "pi")
	gone := filepath.Join(h.dir, "nowhere", "claude")
	quits := filepath.Join(h.dir, "quits", "claude")
	if err := os.MkdirAll(filepath.Dir(quits), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(quits, []byte("#!/bin/sh\necho 'quits: no account here' >&2\nexit 3\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	h.tmux("set-option", "-g", "@tmag-start-gone", gone+" --model x")
	h.tmux("set-option", "-g", "@tmag-start-quits", quits)
	// oh-my-pi, which the PATH lacks, by a path of its own.
	h.tmux("set-option", "-g", "@tmag-start-pinned", filepath.Join(bin, "omp")+" --model x")
	// A window opened by mistake would stay, dead, to be counted.
	h.tmux("set-option", "-g", "remain-on-exit", "on")
	windows := func() int { return len(strings.Split(h.tmux("list-windows", "-a"), "\n")) }
	before := windows()

	out := person(h, `t="$TMAG_BIN"
"$t" dirs --json >"$OUT" 2>&1
"$t" start omp >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start gone --dir "$1" >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"`, h.dir)
	readEventually(t, out,
		"tmag start: usage: omp is not on the PATH tmag runs with, the one the window it opens gets\n"+
			"next: tmag dirs lists the agents this computer has: claude, codex, pi; only the person can put omp on that PATH\nexit 2",
		"tmag start: usage: @tmag-start-gone runs "+gone+", which names no program this computer can run\n"+
			"next: tmag dirs lists the agents this computer has: claude, codex, pi; only the person can put claude at "+gone+
			", or set @tmag-start-gone to a command this computer has\nexit 2")
	if got := windows(); got != before+1 {
		t.Fatalf("refused starts opened %d windows beside the person's: %s", got-before-1, h.tmux("list-windows", "-a", "-F", "#{window_index} #{pane_start_command}"))
	}
	b, _ := os.ReadFile(out)
	var doc struct {
		Places query.Places `json:"places"`
	}
	if err := json.Unmarshal([]byte(strings.SplitN(string(b), "\n", 2)[0]), &doc); err != nil {
		t.Fatalf("dirs --json: %v\n%s", err, b)
	}
	want := []query.Template{{Name: "gone", Agent: "claude", Missing: true}, {Name: "pinned", Agent: "omp", Resume: true}, {Name: "quits", Agent: "claude", Resume: true}}
	if got := doc.Places.Agents; !slices.Equal(got, []query.Installed{{Name: "claude", Resume: true}, {Name: "codex", Resume: true}, {Name: "pi", Resume: true}}) || !slices.Equal(doc.Places.Templates, want) {
		t.Fatalf("dirs lists agents %+v and templates %+v", got, doc.Places.Templates)
	}

	// serve runs with the PATH of the client that opened it, as its windows do.
	call := serving(h)
	before = windows()
	if code, body := call(http.MethodGet, "/v2/dirs", ""); code != http.StatusOK || !strings.Contains(body, `"agents":[{"name":"claude","resume":true},{"name":"codex","resume":true},{"name":"pi","resume":true}],`+
		`"templates":[{"name":"gone","agent":"claude","missing":true,"resume":false},{"name":"pinned","agent":"omp","resume":true},{"name":"quits","agent":"claude","resume":true}]`) {
		t.Fatalf("GET /v2/dirs: %d %s", code, body)
	}
	if code, body := call(http.MethodPost, "/v2/act", `{"verb":"start","agent":"omp","dir":"`+h.dir+`"}`); code != http.StatusBadRequest ||
		!strings.Contains(body, `"code":"usage","message":"usage: omp is not on the PATH tmag runs with`) {
		t.Fatalf("a start of omp through serve: %d %s", code, body)
	}
	if got := windows(); got != before {
		t.Fatalf("a refused start through serve opened %d windows", got-before)
	}

	// With remain-on-exit still on, the start ends once the pane is dead,
	// well within its two minutes, and the pane keeps what the agent printed.
	dead := filepath.Join(h.dir, "dead")
	person(h, `"$TMAG_BIN" start quits >"$1" 2>&1; echo "exit $?" >>"$1"`, dead)
	readEventually(t, dead, "tmag start: claude started in %", ", and its window closed before it showed a session: its program exited with status 3\n"+
		"next: tmux keeps its pane, dead, with what it printed, for the person to see in that window\nexit 1")
	b, _ = os.ReadFile(dead)
	pane := regexp.MustCompile(`started in (%\d+),`).FindSubmatch(b)
	if pane == nil {
		t.Fatalf("the start names no pane: %s", b)
	}
	// tmux's note that the pane is dead scrolls its first row into history.
	if got := h.tmux("capture-pane", "-p", "-S", "-", "-t", string(pane[1])); !strings.Contains(got, "quits: no account here") {
		t.Fatalf("the dead pane shows %q", got)
	}
	if r := h.tmag("", "wait", h.target(string(pane[1]))); r.code != 1 || r.out != "tmag wait: pane "+string(pane[1])+" is dead: its program exited with status 3\n"+
		"next: tmux keeps its pane, dead, with what it printed, for the person to see in that window\n" {
		t.Fatalf("wait on the dead pane: %d %s", r.code, r.out)
	}

	h.tmux("set-option", "-g", "remain-on-exit", "off")
	closed := filepath.Join(h.dir, "closed")
	person(h, `"$TMAG_BIN" start quits >"$1" 2>&1; echo "exit $?" >>"$1"`, closed)
	readEventually(t, closed, "tmag start: claude started in %", ", and its window closed before it showed a session\n"+
		"next: what it printed went with its window: only the person can turn on tmux's remain-on-exit, which keeps such a pane, dead, with what it printed\nexit 1")
}

// A resume opens the agent's own picker of its sessions in a window beside
// the person's, and ends there, with the pane and the log's head: a session
// that ran and ended shows again, under its own id and without a Start
// event, once the person picks it there with tmag keys. Only the person
// works a picker, so an agent's resume is refused before a window opens, as
// one with a prompt or a worktree is. Through serve it is a start with
// resume, and a template's options go before Codex's resume subcommand.
func TestAResumeOpensTheAgentsPicker(t *testing.T) {
	h := start(t)
	f := h.follow()
	// The session runs a turn, and ends as its agent quits.
	ran := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1"}, filepath.Join(bin, "claude"))
	h.waitPane(ran, "idle", "process")
	if r := h.tmag("", "send", sidC[:8], "--wait", "hello"); r.code != 0 {
		t.Fatalf("send --wait: %d %s", r.code, r.out)
	}
	h.tmux("send-keys", "-t", ran, "C-d")
	h.eventually("the session's end", func() bool {
		_, ok := h.sessionOf(sidC)
		return !ok && strings.HasSuffix(h.eventNames(sidC), "SessionEnd: Detach:")
	})
	f.agrees(h)

	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1"})
	out := person(h, `"$TMAG_BIN" start claude --resume --dir "$1" --json >"$OUT" 2>&1`, h.dir)
	readEventually(t, out, "exit 0")
	b, _ := os.ReadFile(out)
	var receipt map[string]json.RawMessage
	var pane eventlog.PaneRef
	var seq int64
	if json.Unmarshal([]byte(strings.SplitN(string(b), "\n", 2)[0]), &receipt) != nil || len(receipt) != 5 ||
		string(receipt["resume"]) != "true" || string(receipt["dir"]) != strconv.Quote(h.dir) ||
		json.Unmarshal(receipt["pane"], &pane) != nil || json.Unmarshal(receipt["seq"], &seq) != nil || pane.ID == "" {
		t.Fatalf("the resume's receipt: %s", b)
	}
	at := h.target(pane.ID)
	h.eventually("the picker on the pane", func() bool {
		r := h.tmag("", "read", at, "--lines", "20")
		return r.code == 0 && strings.Contains(r.out, "Resume a session")
	})
	if _, s, ok := h.paneIn(pane.ID); !ok || s.ID != "" {
		t.Fatalf("before a pick, the picker's pane shows %+v", s)
	}
	r := h.tmag("", "read", at, "--lines", "20", "--json")
	var shot struct {
		Screen string `json:"screen"`
	}
	if r.code != 0 || json.Unmarshal([]byte(r.out), &shot) != nil {
		t.Fatalf("read --lines --json: %d %s", r.code, r.out)
	}
	if r := h.tmag("", "keys", at, "--screen", shot.Screen, "Enter"); r.code != 0 {
		t.Fatalf("keys Enter: %d %s", r.code, r.out)
	}
	// tmag list shows the session that ran running again, in the picker's
	// pane, with the turn it ran before it ended.
	if _, s := h.waitPane(pane.ID, "idle", "process"); s.ID != sidC {
		t.Fatalf("the picked session shows as %+v", s)
	}
	if r := h.tmag("", "read", sidC[:8], "--turns", "1"); r.code != 0 || r.out != "> hello\nanswered: hello\n" {
		t.Fatalf("read --turns 1 of the resumed session: %d %q", r.code, r.out)
	}
	var first, again []string
	for _, e := range h.events(sidC) {
		if e.Event == eventlog.Start {
			t.Fatalf("a Start event for a session no start started: %+v", h.events(sidC))
		}
		if e.Seq <= seq {
			first = append(first, e.Event+":"+e.State)
		} else {
			again = append(again, e.Event+":"+e.State)
		}
	}
	if !strings.HasSuffix(strings.Join(first, " "), "SessionEnd: Detach:") || len(again) == 0 || again[0] != "SessionStart:idle" {
		t.Fatalf("the session's events up to the receipt's seq %d: %v; after it: %v", seq, first, again)
	}
	f.agrees(h)

	panes, outs := team(t, h, sidA)
	windows := func() int { return len(strings.Split(h.tmux("list-windows", "-a"), "\n")) }
	before := windows()
	typed(t, h, panes[0], sidA, "tmag start claude --resume")
	readEventually(t, outs[0], "tool 3 tmag start: refused (agent): only the person picks a session in an agent's resume picker next: only the person picks in an agent's resume picker: start a new session without --resume")
	refused := person(h, `t="$TMAG_BIN"
"$t" start claude --resume go on >"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start claude --resume --worktree feat/x >>"$OUT" 2>&1`)
	readEventually(t, refused,
		"tmag start: usage: a resume picker takes no prompt: the person prompts the session they pick there\nexit 2",
		"tmag start: usage: a resume picker opens in the directory the sessions ran in, which a worktree to add is not\nexit 2")
	if got := windows(); got != before+1 {
		t.Fatalf("refused resumes opened %d windows beside the person's", got-before-1)
	}

	h.tmux("set-option", "-g", "@tmag-start-fast", filepath.Join(bin, "codex")+" -c model_reasoning_effort=low")
	startable(h, map[string]string{"FAKE_SESSION": sidD, "FAKE_HOOKS": "1"})
	call := serving(h)
	code, body := call(http.MethodPost, "/v2/act", `{"verb":"start","template":"fast","dir":"`+h.dir+`","resume":true}`)
	var doc struct {
		Pane    eventlog.PaneRef `json:"pane"`
		Resume  bool             `json:"resume"`
		Session *json.RawMessage `json:"session"`
	}
	if code != http.StatusOK || json.Unmarshal([]byte(body), &doc) != nil || !doc.Resume || doc.Session != nil || doc.Pane.ID == "" {
		t.Fatalf("a resume through serve: %d %s", code, body)
	}
	// tmux may quote a start command that holds spaces.
	if got := strings.Trim(h.tmux("display-message", "-p", "-t", doc.Pane.ID, "#{pane_start_command}"), `"`); got != "exec "+filepath.Join(bin, "codex")+" -c model_reasoning_effort=low resume" {
		t.Fatalf("the template's resume runs %s", got)
	}
	h.eventually("Codex's picker on the pane", func() bool {
		r := h.tmag("", "read", h.target(doc.Pane.ID), "--lines", "20")
		return r.code == 0 && strings.Contains(r.out, "Resume a session")
	})
}

// tmux expands a start directory as a format, and ends a command at an
// argument that ends in ";": tmag gives it the directory as a literal, so a
// path holding #{…} names no other directory, named window or not.
func TestAStartTakesItsDirectoryLiterally(t *testing.T) {
	h := start(t)
	literal := filepath.Join(h.dir, "part #{session_name} #S;")
	for _, d := range []string{literal, filepath.Join(h.dir, "part main main;")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for i, name := range []string{"--name=part-z", "--json"} {
		sid := []string{sidB, sidC}[i]
		startable(h, map[string]string{"FAKE_SESSION": sid, "FAKE_HOOKS": "1"})
		// The path goes by a file: tmux would end the person's command at it.
		at := filepath.Join(h.dir, "dir")
		if err := os.WriteFile(at, []byte(literal), 0o600); err != nil {
			t.Fatal(err)
		}
		out := person(h, `"$TMAG_BIN" start claude `+name+` --dir "$(cat "$1")" >"$OUT" 2>&1`, at)
		readEventually(t, out, sid[:8], "exit 0")
		// On macOS the agent may report the temporary directory unresolved.
		if s := h.waitSession(sid, "idle"); resolved(t, s.Cwd) != resolved(t, literal) {
			t.Fatalf("start %s runs its agent in %q, not %q", name, s.Cwd, literal)
		}
		if ev := startEvent(t, h, sid); ev.Cwd != literal {
			t.Fatalf("start %s logs its directory as %q", name, ev.Cwd)
		}
	}
}

// resolved is path as tmux and git name it: on macOS, /var is /private/var.
func resolved(t *testing.T, path string) string {
	t.Helper()
	r, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatal(err)
	}
	return r
}
