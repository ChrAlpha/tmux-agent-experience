package e2e

import (
	"bufio"
	"encoding/json"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
	"github.com/ChrAlpha/tmux-agent-experience/internal/transcript"
)

// agyTranscriptOf is where the fake Antigravity CLI, run in dir, keeps the
// transcript of a conversation.
func agyTranscriptOf(dir, conversation string) eventlog.Transcript {
	return eventlog.Transcript{Path: filepath.Join(dir, ".gemini", "antigravity-cli", "brain", conversation, ".system_generated", "logs", "transcript_full.jsonl"), Format: "agy-jsonl"}
}

// agyTurns is read --turns N --json of a session.
func agyTurns(t *testing.T, h *harness, sid, n string) []transcript.Turn {
	t.Helper()
	r := h.tmag("", "read", sid[:8], "--turns", n, "--json")
	var doc struct {
		Turns []transcript.Turn `json:"turns"`
	}
	if r.code != 0 || json.Unmarshal([]byte(r.out), &doc) != nil {
		t.Fatalf("read --turns %s: %d %s", n, r.code, r.out)
	}
	return doc.Turns
}

// agyAnswered waits until the session in pane has answered line, its first
// prompt: Antigravity CLI reports its start right before that prompt's
// turn, so its pane shows it idle a moment before the turn runs.
func agyAnswered(t *testing.T, h *harness, pane, sid, line string) (query.Pane, query.Session) {
	t.Helper()
	lastReply(t, h, sid, line)
	return h.waitPane(pane, "idle", "process")
}

// heldNowhere fails if anything under tmag's state directory holds text.
func heldNowhere(t *testing.T, h *harness, text string) {
	t.Helper()
	err := filepath.WalkDir(h.state, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || d.Type()&fs.ModeType != 0 {
			return err
		}
		if b, _ := os.ReadFile(path); strings.Contains(string(b), text) {
			t.Errorf("%s holds %q", path, text)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// Antigravity CLI reports its conversation's start only at its first
// prompt: until then its pane shows no session; from then on the pane shows
// it by process proof, with the transcript tmag reads. A person's prompt
// while it is idle is typed into its pane, a paste it takes whole, and
// starts a turn, whose reply and updates read gives under the turn list
// reports. While a turn runs, a prompt is refused and nothing is typed; once
// it ended, send --wait delivers. /quit reports nothing: the session ends
// with its process.
func TestAgyShowsItsSessionInItsPane(t *testing.T) {
	h := start(t)
	f := h.follow()
	out := filepath.Join(h.dir, "a")
	pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_KEYS": "1", "FAKE_TURN_MS": "300"}, filepath.Join(bin, "agy"))
	h.eventually("the agent's pane", func() bool { p, _, ok := h.paneIn(pane); return ok && p.Agent == "agy" })
	if p, s, _ := h.paneIn(pane); p.Session != "" || p.Evidence != "" || s.ID != "" {
		t.Fatalf("before a prompt, pane %+v shows %+v", p, s)
	}
	if _, ok := h.sessionOf(sidA); ok {
		t.Fatal("a session listed before its first prompt")
	}
	f.agrees(h)

	h.tmux("send-keys", "-t", pane, "count the zebras", "Enter")
	p, s := agyAnswered(t, h, pane, sidA, "count the zebras")
	if s.ID != sidA || s.Agent != "agy" || s.Runtime != "terminal" || p.Command != "agy" || p.View != "main" || s.Turn != "1" ||
		!slices.Equal(s.Capabilities, []string{"send", "interrupt"}) || len(s.Subagents) != 0 {
		t.Fatalf("pane %+v shows %+v", p, s)
	}
	if want := agyTranscriptOf(h.dir, sidA); s.Transcript == nil || *s.Transcript != want {
		t.Fatalf("transcript = %+v, want %+v", s.Transcript, want)
	}
	if got, want := h.eventNames(sidA), "SessionStart:idle Attach:idle PreInvocation:working Stop:idle"; got != want {
		t.Fatalf("events = %s, want %s", got, want)
	}
	// The prompt each hook was given is in the agent's transcript alone.
	heldNowhere(t, h, "count the zebras")
	f.agrees(h)

	r := h.tmag("first line\nreview the diff", "send", sidA[:8], "--wait", "--json", "-")
	if r.code != 0 || !strings.Contains(r.out, `"state":"idle"`) {
		t.Fatalf("send --wait: %d %s", r.code, r.out)
	}
	if i := slices.IndexFunc(h.events(sidA), func(e eventlog.Event) bool { return e.Event == eventlog.Send }); i < 0 || h.events(sidA)[i].Via != "pane" {
		t.Fatalf("the person's prompt did not take the pane: %+v", h.events(sidA))
	}
	readEventually(t, out, "count the zebras\nfirst line\nreview the diff\n")
	if r := h.tmag("", "read", sidA[:8], "--last"); r.code != 0 || r.out != "answered: review the diff\n" {
		t.Fatalf("read --last: %d %q", r.code, r.out)
	}

	// A turn that writes on its way, as the model calls its tools.
	if r := h.tmag("", "send", sidA[:8], "sleep reading the code"); r.code != 0 {
		t.Fatalf("send: %d %s", r.code, r.out)
	}
	h.waitSession(sidA, "working")
	h.tmux("send-keys", "-t", pane, "/say running the tests", "Enter")
	h.eventually("the running turn's updates", func() bool { return len(agyTurns(t, h, sidA, "1")[0].Updates) == 2 })
	if r := h.tmag("", "send", sidA[:8], "too soon"); r.code != 3 || !strings.Contains(r.out, "refused (busy)") {
		t.Fatalf("send while working: %d %s", r.code, r.out)
	}
	if r := h.tmag("", "read", sidA[:8], "--last"); r.code != 3 || !strings.Contains(r.out, "refused (busy)") {
		t.Fatalf("read --last while working: %d %s", r.code, r.out)
	}
	h.tmux("send-keys", "-t", pane, "/end", "Enter")
	h.waitSession(sidA, "idle")
	if b, _ := os.ReadFile(out); strings.Contains(string(b), "too soon") || strings.Contains(h.tmux("capture-pane", "-p", "-t", pane), "too soon") {
		t.Fatalf("a refused prompt reached the pane:\n%s", b)
	}
	s, _ = h.sessionOf(sidA)
	if r := h.tmag("", "read", sidA[:8], "--last", "--json"); r.code != 0 || !strings.Contains(r.out, `"turn":"`+s.Turn+`"`) || !strings.Contains(r.out, `"text":"answered: sleep reading the code"`) {
		t.Fatalf("read --last --json of turn %s: %d %s", s.Turn, r.code, r.out)
	}
	turns := agyTurns(t, h, sidA, "3")
	if len(turns) != 3 || turns[0].ID != "1" {
		t.Fatalf("turns: %+v", turns)
	}
	last := turns[2]
	var updates []string
	for _, u := range last.Updates {
		updates = append(updates, u.Text)
		if u.At.Before(last.Since) || last.Until.Before(u.At) {
			t.Errorf("update %+v outside its turn's %v to %v", u, last.Since, last.Until)
		}
	}
	if last.ID != s.Turn || !reflect.DeepEqual(given(t, last), []transcript.Prompt{{Text: "sleep reading the code"}}) || last.Reply != "answered: sleep reading the code" ||
		!slices.Equal(updates, []string{"reading the code", "running the tests"}) {
		t.Fatalf("the last turn: %+v, list reports turn %s", last, s.Turn)
	}
	if !reflect.DeepEqual(given(t, turns[1]), []transcript.Prompt{{Text: "first line\nreview the diff"}}) || turns[1].Reply != "answered: review the diff" {
		t.Fatalf("the pasted prompt's turn: %+v", turns[1])
	}

	// Once the turn ended, the prompt refused while it ran goes through.
	if r := h.tmag("", "send", sidA[:8], "--wait", "too", "soon"); r.code != 0 {
		t.Fatalf("send --wait after the turn: %d %s", r.code, r.out)
	}
	lastReply(t, h, sidA, "too soon")
	if got := h.eventNames(sidA); !strings.HasSuffix(got, "Send: PreInvocation:working Stop:idle") {
		t.Fatalf("events = %s", got)
	}
	f.agrees(h)

	h.tmux("send-keys", "-t", pane, "/quit", "Enter")
	h.eventually("the session's end with its process", func() bool { _, ok := h.sessionOf(sidA); return !ok })
	f.agrees(h)
}

// tmag's interrupt presses Escape in the pane, which ends Antigravity CLI's
// turn with no hook: tmag records the session idle itself, and the next
// turn has an id of its own. What the person typed while the turn ran goes
// back to agy's prompt box, unsent. An Escape the person presses shows only
// at the agent's next turn.
func TestAgyInterruptThroughThePane(t *testing.T) {
	h := start(t)
	f := h.follow()
	out := filepath.Join(h.dir, "a")
	pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_KEYS": "1", "FAKE_TURN_MS": "300"}, filepath.Join(bin, "agy"), "-i", "hello")
	agyAnswered(t, h, pane, sidA, "hello")
	if r := h.tmag("", "interrupt", sidA[:8]); r.code != 3 || !strings.Contains(r.out, "idle") {
		t.Fatalf("interrupt an idle agent: %d %s", r.code, r.out)
	}

	if r := h.tmag("", "send", sidA[:8], "sleep"); r.code != 0 {
		t.Fatalf("send: %d %s", r.code, r.out)
	}
	h.waitSession(sidA, "working")
	cut, _ := h.sessionOf(sidA)
	h.tmux("send-keys", "-t", pane, "queued words", "Enter")
	r := h.tmag("", "interrupt", sidA[:8], "--json")
	if r.code != 0 || !strings.Contains(r.out, `"via":"pane"`) {
		t.Fatalf("interrupt: %d %s", r.code, r.out)
	}
	readEventually(t, out, "sleep\ninterrupted\ndraft queued words\n")
	if got := h.eventNames(sidA); !strings.HasSuffix(got, "Send: PreInvocation:working Halt:idle") {
		t.Fatalf("events = %s", got)
	}
	f.agrees(h)
	if r := h.tmag("", "interrupt", sidA[:8]); r.code != 3 || !strings.Contains(r.out, "idle") {
		t.Fatalf("second interrupt: %d %s", r.code, r.out)
	}

	if r := h.tmag("", "send", sidA[:8], "--wait", "next"); r.code != 0 {
		t.Fatalf("send after an interrupt: %d %s", r.code, r.out)
	}
	lastReply(t, h, sidA, "next")
	s, _ := h.sessionOf(sidA)
	turns := agyTurns(t, h, sidA, "2")
	if s.Turn == cut.Turn || len(turns) != 2 || turns[0].ID != cut.Turn || turns[0].Reply != "" || turns[1].ID != s.Turn ||
		!reflect.DeepEqual(given(t, turns[1]), []transcript.Prompt{{Text: "next"}}) {
		t.Fatalf("after the interrupted turn %s, the session is in turn %s; turns %+v", cut.Turn, s.Turn, turns)
	}
	if b, _ := os.ReadFile(out); strings.Contains(string(b), "\nqueued words\n") {
		t.Fatalf("the draft was sent:\n%s", b)
	}
	f.agrees(h)

	// The person's own Escape tells no hook: the session shows working
	// until the agent's next turn ends.
	if r := h.tmag("", "send", sidA[:8], "sleep"); r.code != 0 {
		t.Fatalf("send: %d %s", r.code, r.out)
	}
	h.waitSession(sidA, "working")
	h.tmux("send-keys", "-t", pane, "Escape")
	readEventually(t, out, "next\nsleep\ninterrupted\n")
	if s, _ := h.sessionOf(sidA); s.State != "working" {
		t.Fatalf("after the person's Escape the session is %s", s.State)
	}
	h.tmux("send-keys", "-t", pane, "go on", "Enter")
	lastReply(t, h, sidA, "go on")
	h.waitSession(sidA, "idle")
	f.agrees(h)
}

// Antigravity CLI's tool runs tmag as the agent, its conversation named by
// the variable it sets for its tools: a prompt it sends a peer carries
// tmag's first line, and it does not act on its own session.
func TestAgyToolProvesItsCaller(t *testing.T) {
	h := start(t)
	f := h.follow()
	outA, outB := filepath.Join(h.dir, "a"), filepath.Join(h.dir, "b")
	a := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_OUT": outA, "FAKE_HOOKS": "1", "FAKE_KEYS": "1", "FAKE_TURN_MS": "300"}, filepath.Join(bin, "agy"), "-i", "hello")
	b := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidB, "FAKE_OUT": outB, "FAKE_HOOKS": "1", "FAKE_KEYS": "1", "FAKE_TURN_MS": "300"}, filepath.Join(bin, "agy"), "-i", "hello")
	agyAnswered(t, h, a, sidA, "hello")
	agyAnswered(t, h, b, sidB, "hello")
	tools := func() []string {
		lines, _ := os.ReadFile(outA)
		var got []string
		for _, l := range strings.Split(string(lines), "\n") {
			if strings.HasPrefix(l, "tool ") {
				got = append(got, l)
			}
		}
		return got
	}
	h.tmux("send-keys", "-t", a, "tmag send "+sidB[:8]+" --wait hello there", "Enter")
	h.eventually("agy prompts its peer", func() bool { return len(tools()) == 1 })
	if got := tools()[0]; got != "tool 0 "+sidB[:8]+" idle" {
		t.Fatalf("send from agy: %s", got)
	}
	readEventually(t, outB, "[tmag] From agy "+sidA+", another agent. Answer in your final message.\nhello there\n")
	events := h.events(sidB)
	if i := slices.IndexFunc(events, func(e eventlog.Event) bool { return e.Event == eventlog.Send }); i < 0 || events[i].Via != "pane" ||
		events[i].By == nil || *events[i].By != (eventlog.Actor{Agent: "agy", Session: sidA}) {
		t.Fatalf("the peer's Send events: %+v", events)
	}
	lastReply(t, h, sidB, "hello there")
	// The peer's prompt, pasted, is one prompt, whole.
	if turns := agyTurns(t, h, sidB, "1"); len(turns) != 1 ||
		!reflect.DeepEqual(given(t, turns[0]), []transcript.Prompt{{Text: "[tmag] From agy " + sidA + ", another agent. Answer in your final message.\nhello there"}}) {
		t.Fatalf("the peer's turn: %+v", turns)
	}
	h.waitSession(sidA, "idle")
	h.tmux("send-keys", "-t", a, "tmag interrupt "+sidA[:8], "Enter")
	h.eventually("agy interrupts itself", func() bool { return len(tools()) == 2 })
	if got := tools()[1]; !strings.HasPrefix(got, "tool 3 ") || !strings.Contains(got, "refused (self)") {
		t.Fatalf("interrupt from agy: %s", got)
	}
	f.agrees(h)
}

// Antigravity CLI shows its session only from its first prompt: tmag starts
// it with one of its own, -i, and once that prompt's turn ended gives it
// its task through its pane, as an agent's start or a template's by the
// person. It opens no picker of the conversations to resume, which dirs
// says.
func TestAgyStartsOnAFirstPromptOfTmags(t *testing.T) {
	h := start(t)
	f := h.follow()
	panes, outs := team(t, h, sidA)
	outC, outD := filepath.Join(h.dir, "c"), filepath.Join(h.dir, "d")
	startable(h, map[string]string{"FAKE_SESSION": sidC, "FAKE_HOOKS": "1", "FAKE_KEYS": "1", "FAKE_TURN_MS": "500", "FAKE_OUT": outC})

	typed(t, h, panes[0], sidA, "tmag start agy --reply --timeout 20s -- tmag reply "+sidA+" at once")
	readEventually(t, outs[0], "tool 0 started agy "+sidC[:8]+" in %", "sent to "+sidC[:8]+" (pane)")
	readEventually(t, outC, "tmag started you in this tmux window. Reply ready, and wait for the next prompt.",
		"[tmag] From claude "+sidA+", another agent. When done, send your answer on stdin to: tmag reply "+sidA+" -\ntmag reply "+sidA+" at once\n",
		"tool 0 replied to "+sidA[:8])
	if b, _ := os.ReadFile(outC); strings.Index(string(b), "[tmag] From") < strings.Index(string(b), "tmag started you") {
		t.Fatalf("agy took its task before tmag's first prompt:\n%s", b)
	}
	s := h.waitSession(sidC, "idle")
	if got := owes(t, h, sidC); got != nil {
		t.Fatalf("agy still owes %+v after its reply", got)
	}
	if ev := startEvent(t, h, sidC); ev.By == nil || *ev.By != (eventlog.Actor{Agent: "claude", Session: sidA}) || ev.Pane == nil || len(s.Panes) != 1 || s.Panes[0].ID != ev.Pane.ID {
		t.Fatalf("Start event = %+v; the session shows in %+v", ev, s.Panes)
	}
	h.eventually("A takes agy's reply", func() bool {
		b, _ := os.ReadFile(outs[0])
		if strings.Contains(string(b), "message [tmag] Reply from agy "+sidC+", another agent, to your prompt. Do not reply to it.\nat once") {
			return true
		}
		r := h.tmag("", "read", sidA[:8], "--last")
		return r.code == 0 && r.out == "answered: at once\n"
	})
	f.agrees(h)

	// A template that runs agy, by the person, with a prompt.
	h.tmux("set-option", "-g", "@tmag-start-gem", filepath.Join(bin, "agy")+" --model fast")
	startable(h, map[string]string{"FAKE_SESSION": sidD, "FAKE_OUT": outD})
	out := person(h, `t="$TMAG_BIN"
"$t" start agy --resume >"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" start gem --resume >>"$OUT" 2>&1; echo "exit $?" >>"$OUT"
"$t" dirs --json >>"$OUT" 2>&1
"$t" start gem -- review the parser >>"$OUT" 2>&1`)
	readEventually(t, out,
		"tmag start: usage: tmag opens no resume picker of agy\nexit 2\ntmag start: usage: tmag opens no resume picker of agy\nexit 2\n",
		"started agy "+sidD[:8]+" in %", "sent to "+sidD[:8]+" (pane)", "exit 0")
	readEventually(t, outD, "tmag started you in this tmux window. Reply ready, and wait for the next prompt.", "\nreview the parser\n")
	lastReply(t, h, sidD, "review the parser")
	if ev := startEvent(t, h, sidD); ev.By != nil || ev.Template != "gem" {
		t.Fatalf("Start event = %+v", ev)
	}
	b, _ := os.ReadFile(out)
	var doc struct {
		Places query.Places `json:"places"`
	}
	sc := bufio.NewScanner(strings.NewReader(string(b)))
	for sc.Scan() {
		if strings.HasPrefix(sc.Text(), "{") && json.Unmarshal(sc.Bytes(), &doc) == nil {
			break
		}
	}
	if !slices.Contains(doc.Places.Agents, query.Installed{Name: "agy"}) || !slices.Contains(doc.Places.Templates, query.Template{Name: "gem", Agent: "agy"}) {
		t.Fatalf("dirs lists agents %+v and templates %+v", doc.Places.Agents, doc.Places.Templates)
	}
	f.agrees(h)
}

// Antigravity CLI run for a program (-p), outside a pane or in one, reports
// as it does in a terminal: its session is a service, which no pane shows
// and no verb reaches, and ends with the process once its turn ended.
func TestAgyServingAProgramIsNoClient(t *testing.T) {
	h := start(t)
	f := h.follow()
	cmd := exec.Command(filepath.Join(bin, "agy"), "-p", "sleep")
	cmd.Dir = h.dir
	cmd.Env = append(os.Environ(), "TMAG_BIN="+filepath.Join(bin, "tmag"), "FAKE_SESSION="+sidA, "FAKE_HOOKS=1")
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	var printed strings.Builder
	cmd.Stdout = &printed
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill() // ended by the test already
		_ = cmd.Wait()
	})
	pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidB, "FAKE_HOOKS": "1"}, filepath.Join(bin, "agy"), "--print", "sleep")
	for _, sid := range []string{sidA, sidB} {
		s := h.waitSession(sid, "working")
		if s.Runtime != "service" || len(s.Capabilities) != 0 || len(s.Panes) != 0 {
			t.Fatalf("session %+v", s)
		}
		if r := h.tmag("", "send", sid[:8], "hello"); r.code != 3 || !strings.Contains(r.out, "refused (unsupported)") {
			t.Fatalf("send: %d %s", r.code, r.out)
		}
		if r := h.tmag("", "interrupt", sid[:8]); r.code != 3 || !strings.Contains(r.out, "refused (unsupported)") {
			t.Fatalf("interrupt: %d %s", r.code, r.out)
		}
	}
	if p, shown, ok := h.paneIn(pane); ok && shown.ID != "" {
		t.Fatalf("pane %+v shows %+v", p, shown)
	}
	f.agrees(h)

	if _, err := in.Write([]byte("/end\n")); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err != nil || printed.String() != "answered: sleep\n" {
		t.Fatalf("agy -p: %v, printed %q", err, printed.String())
	}
	h.tmux("send-keys", "-t", pane, "/end", "Enter")
	for _, sid := range []string{sidA, sidB} {
		h.eventually("the session's end with its process", func() bool { _, ok := h.sessionOf(sid); return !ok })
		if got := h.eventNames(sid); !strings.HasPrefix(got, "SessionStart:idle PreInvocation:working Stop:idle") {
			t.Fatalf("events = %s", got)
		}
	}
	f.agrees(h)
}

// A subagent of Antigravity CLI reports under a conversation of its own,
// rooted at the session's, with a transcript of its own: the session keeps
// its own transcript, and shows the subagent running, after the turn that
// started it ended too, until the subagent's Stop. Its message then starts
// a turn, which read gives as a task's.
func TestAgySubagentRunsUntilItsStop(t *testing.T) {
	h := start(t)
	f := h.follow()
	out := filepath.Join(h.dir, "a")
	pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_KEYS": "1", "FAKE_TURN_MS": "300"}, filepath.Join(bin, "agy"), "-i", "hello")
	agyAnswered(t, h, pane, sidA, "hello")
	sub, transcriptA := sidA+"-sub", agyTranscriptOf(h.dir, sidA)

	if r := h.tmag("", "send", sidA[:8], "subagent"); r.code != 0 {
		t.Fatalf("send: %d %s", r.code, r.out)
	}
	h.eventually("the turn ends while the subagent runs", func() bool {
		s, ok := h.sessionOf(sidA)
		return ok && s.State == "working" && s.Kind == "background" && h.loggedState(sidA) == "working" &&
			strings.HasSuffix(h.eventNames(sidA), "Stop:working")
	})
	s, _ := h.sessionOf(sidA)
	if !slices.Equal(s.Subagents, []string{sub}) || s.Transcript == nil || *s.Transcript != transcriptA {
		t.Fatalf("while its subagent runs: %+v, transcript %+v", s, s.Transcript)
	}
	for _, e := range h.events(sidA) {
		if e.Transcript != nil && *e.Transcript != transcriptA {
			t.Fatalf("event %s reports transcript %+v", e.Event, e.Transcript)
		}
	}
	if turns := agyTurns(t, h, sidA, "1"); len(turns) != 1 || turns[0].ID != s.Turn || turns[0].Reply != "answered: subagent" {
		t.Fatalf("the turn that started the subagent: %+v, list reports turn %s", turns, s.Turn)
	}
	f.agrees(h)

	h.tmux("send-keys", "-t", pane, "/end", "Enter")
	lastReply(t, h, sidA, "subagent done")
	s = h.waitSession(sidA, "idle")
	if len(s.Subagents) != 0 || s.Transcript == nil || *s.Transcript != transcriptA {
		t.Fatalf("after its subagent's Stop: %+v, transcript %+v", s, s.Transcript)
	}
	turns := agyTurns(t, h, sidA, "2")
	if len(turns) != 2 || turns[1].ID != s.Turn || !reflect.DeepEqual(given(t, turns[1]), []transcript.Prompt{{Text: "subagent done", From: "task"}}) ||
		turns[1].Reply != "answered: subagent done" || turns[0].Reply != "answered: subagent" {
		t.Fatalf("turns %+v, list reports turn %s", turns, s.Turn)
	}
	f.agrees(h)
}

// A conversation Antigravity CLI resumes reports no start: its first
// prompt's model call shows its session in its pane, and its turns number
// on from the steps its transcript holds.
func TestAgyResumedConversationShowsAtItsFirstPrompt(t *testing.T) {
	h := start(t)
	out := filepath.Join(h.dir, "a")
	env := map[string]string{"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_KEYS": "1", "FAKE_TURN_MS": "300"}
	pane := h.spawn(h.dir, env, filepath.Join(bin, "agy"), "-i", "hello")
	agyAnswered(t, h, pane, sidA, "hello")
	h.tmux("send-keys", "-t", pane, "/quit", "Enter")
	h.eventually("the session's end with its process", func() bool { _, ok := h.sessionOf(sidA); return !ok })

	pane = h.spawn(h.dir, env, filepath.Join(bin, "agy"), "--conversation", sidA)
	h.tmux("send-keys", "-t", pane, "once more", "Enter")
	_, s := h.waitPane(pane, "idle", "process")
	if s.ID != sidA || s.Turn != "3" {
		t.Fatalf("the resumed session: %+v", s)
	}
	if got := h.eventNames(sidA); strings.Count(got, "SessionStart:") != 1 || !strings.HasSuffix(got, "Stop:idle PreInvocation:working Attach:working Stop:idle") {
		t.Fatalf("events = %s", got)
	}
	turns := agyTurns(t, h, sidA, "5")
	if len(turns) != 2 || turns[0].ID != "1" || turns[1].ID != "3" || turns[1].Reply != "answered: once more" {
		t.Fatalf("turns %+v", turns)
	}
}
