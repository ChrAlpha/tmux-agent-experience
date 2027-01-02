package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/transcript"
)

// read --turns gives a session's turns from the agent's own transcript in
// any state, oldest first: each prompt, as it was sent where Claude Code
// folded it as a paste, the reply read --last gives, and in JSON what the
// agent wrote on its way and when the turn ran.
func TestReadTurns(t *testing.T) {
	for _, agent := range []string{"claude", "codex", "pi"} {
		t.Run(agent, func(t *testing.T) {
			h := start(t)
			// Keys as a TUI reads them: a terminal's line discipline would
			// hold no line as long as the long prompt below.
			pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_HOOKS": "1", "FAKE_TURN_MS": "300", "FAKE_KEYS": "1"}, filepath.Join(bin, agent))
			h.waitPane(pane, "idle", "process")
			turns := func(n string) []transcript.Turn {
				t.Helper()
				r := h.tmag("", "read", h.target(pane), "--turns", n, "--json")
				var doc struct {
					Turns   []transcript.Turn `json:"turns"`
					Earlier *bool             `json:"earlier"`
				}
				if r.code != 0 || json.Unmarshal([]byte(r.out), &doc) != nil || doc.Earlier == nil {
					t.Fatalf("read --turns %s: %d %s", n, r.code, r.out)
				}
				for i := range doc.Turns {
					doc.Turns[i] = untimed(t, doc.Turns[i])
				}
				return doc.Turns
			}
			if got := turns("5"); len(got) != 0 {
				t.Fatalf("turns before the first prompt: %+v", got)
			}
			for _, prompt := range []string{"hello", "line one\ntwo\nthree\nagain"} {
				if r := h.tmag(prompt, "send", h.target(pane), "--wait", "-"); r.code != 0 {
					t.Fatalf("send %q: %d %s", prompt, r.code, r.out)
				}
			}
			s, _ := h.sessionOf(sidA)
			want := []transcript.Turn{
				{ID: "t1", Prompts: []transcript.Prompt{{Text: "hello"}}, Reply: "answered: hello"},
				{ID: s.Turn, Prompts: []transcript.Prompt{{Text: "line one\ntwo\nthree\nagain"}}, Reply: "answered: again"},
			}
			if got := turns("5"); !reflect.DeepEqual(got, want) {
				t.Fatalf("turns:\n got %+v\nwant %+v", got, want)
			}
			if r := h.tmag("", "read", sidA[:8], "--turns", "1"); r.code != 0 || r.out != "> line one\n> two\n> three\n> again\nanswered: again\n" {
				t.Fatalf("read --turns 1: %d %q", r.code, r.out)
			}

			// A reply longer than --turns gives whole comes whole by its
			// turn's id, as any of the last turns does.
			long := strings.Repeat("x", 20<<10)
			if r := h.tmag(long, "send", h.target(pane), "--wait", "-"); r.code != 0 {
				t.Fatalf("send a long prompt: %d %s", r.code, r.out)
			}
			s, _ = h.sessionOf(sidA)
			if got := turns("1"); len(got) != 1 || got[0].ID != s.Turn || !got[0].Cut {
				t.Fatalf("the long turn in --turns: %+v", got)
			}
			whole := func(id string) transcript.Turn {
				t.Helper()
				r := h.tmag("", "read", sidA[:8], "--turn", id, "--json")
				var doc struct {
					Turns []transcript.Turn `json:"turns"`
				}
				if r.code != 0 || json.Unmarshal([]byte(r.out), &doc) != nil || len(doc.Turns) != 1 {
					t.Fatalf("read --turn %s: %d %s", id, r.code, r.out)
				}
				return doc.Turns[0]
			}
			if got := whole(s.Turn); got.Cut || got.Reply != "answered: "+long || !reflect.DeepEqual(given(t, got), []transcript.Prompt{{Text: long}}) {
				t.Fatalf("the long turn whole: cut %v, reply %d bytes, %d prompts", got.Cut, len(got.Reply), len(got.Prompts))
			}
			if got := untimed(t, whole("t1")); !reflect.DeepEqual(got, want[0]) {
				t.Fatalf("the first turn whole: %+v", got)
			}
			if r := h.tmag("", "read", sidA[:8], "--turn", "nope"); r.code != 1 || !strings.Contains(r.out, "no such turn: the transcript of "+sidA+" holds no turn nope") ||
				strings.Contains(r.out, "no such agent") || !strings.Contains(r.out, "--turns 20") {
				t.Fatalf("read --turn of no turn: %d %s", r.code, r.out)
			}
			if r := h.tmag("", "read", sidA[:8], "--turn", "t1", "--last"); r.code != 2 {
				t.Fatalf("read --turn --last: %d %s", r.code, r.out)
			}

			// A turn that runs until /end ends it: a timed one may end
			// before a slow runner reads it. What it writes on its way are
			// its updates: the words after sleep as it starts, then what
			// /say writes.
			if r := h.tmag("", "send", sidA[:8], "sleep reading the code"); r.code != 0 {
				t.Fatalf("send: %d %s", r.code, r.out)
			}
			h.waitSession(sidA, "working")
			texts := func(u []transcript.Update) []string {
				var got []string
				for _, x := range u {
					got = append(got, x.Text)
				}
				return got
			}
			h.eventually("the running turn's update", func() bool { return len(turns("1")[0].Updates) == 1 })
			if got := turns("1"); !reflect.DeepEqual(given(t, got[0]), []transcript.Prompt{{Text: "sleep reading the code"}}) || got[0].Reply != "" ||
				!slices.Equal(texts(got[0].Updates), []string{"reading the code"}) || got[0].Updates[0].At.IsZero() {
				t.Fatalf("a running turn: %+v", got)
			}
			h.tmux("send-keys", "-t", pane, "/say running the tests", "Enter")
			h.eventually("the running turn's second update", func() bool { return len(turns("1")[0].Updates) == 2 })
			h.tmux("send-keys", "-t", pane, "/end", "Enter")
			h.waitSession(sidA, "idle")
			s, _ = h.sessionOf(sidA)
			ended := whole(s.Turn)
			if ended.Reply != "answered: sleep reading the code" || !slices.Equal(texts(ended.Updates), []string{"reading the code", "running the tests"}) ||
				ended.Since.IsZero() || ended.Updates[0].At.Before(ended.Since) || ended.Updates[1].At.Before(ended.Updates[0].At) || ended.Until.Before(ended.Updates[1].At) {
				t.Fatalf("the ended turn: %+v", ended)
			}
			if got := turns("1"); !reflect.DeepEqual(got[0].Updates, ended.Updates) {
				t.Fatalf("the ended turn in --turns: %+v", got)
			}
			// Text gives the prompts and the reply alone.
			if r := h.tmag("", "read", sidA[:8], "--turns", "1"); r.code != 0 || r.out != "> sleep reading the code\nanswered: sleep reading the code\n" {
				t.Fatalf("read --turns 1 of the turn with updates: %d %q", r.code, r.out)
			}
			if r := h.tmag("", "read", sidA[:8], "--turns", "21"); r.code != 2 || !strings.Contains(r.out, "1 to 20") {
				t.Fatalf("read --turns 21: %d %s", r.code, r.out)
			}
			for _, args := range [][]string{{"--before", "t1"}, {"--turns", "2", "--before", ""}, {"--turn", "t1", "--before", "t1"}, {"--last", "--before", "t1"}} {
				if r := h.tmag("", append([]string{"read", sidA[:8]}, args...)...); r.code != 2 {
					t.Fatalf("read %v: %d %s", args, r.code, r.out)
				}
			}
		})
	}
}

// untimed is a turn without its times, which the transcript gives as the
// turn ran: from its first line to its last.
func untimed(t *testing.T, turn transcript.Turn) transcript.Turn {
	t.Helper()
	if turn.Since.IsZero() || turn.Until.Before(turn.Since) {
		t.Fatalf("turn %s ran from %v until %v", turn.ID, turn.Since, turn.Until)
	}
	turn.Prompts = given(t, turn)
	turn.Since, turn.Until = time.Time{}, time.Time{}
	return turn
}

// given is what a turn was given without when, which the transcript gives as
// the turn ran.
func given(t *testing.T, turn transcript.Turn) []transcript.Prompt {
	t.Helper()
	prompts := slices.Clone(turn.Prompts)
	for i, p := range prompts {
		if p.At.Before(turn.Since) || turn.Until.Before(p.At) {
			t.Fatalf("turn %s, from %v until %v, was given %q at %v", turn.ID, turn.Since, turn.Until, p.Text, p.At)
		}
		prompts[i].At = time.Time{}
	}
	return prompts
}

// Past 20 turns, read --turns --before pages back by turn id to the first
// turn, whose page says no turn is earlier, and the HTTP read gives the same
// pages; a turn the transcript does not hold is not found.
func TestReadTurnsPagesBack(t *testing.T) {
	for _, agent := range []string{"claude", "codex", "pi"} {
		t.Run(agent, func(t *testing.T) {
			h := start(t)
			pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_HOOKS": "1", "FAKE_TURN_MS": "50"}, filepath.Join(bin, agent))
			h.waitPane(pane, "idle", "process")
			const total = transcript.MaxTurns + 3
			for i := range total {
				if r := h.tmag("", "send", sidA[:8], "--wait", fmt.Sprintf("turn %d", i)); r.code != 0 {
					t.Fatalf("send turn %d: %d %s", i, r.code, r.out)
				}
			}
			call := serving(h)
			type page struct {
				Turns   []transcript.Turn `json:"turns"`
				Earlier *bool             `json:"earlier"`
			}
			read := func(before string) page {
				t.Helper()
				args := []string{"read", sidA[:8], "--turns", "20", "--json"}
				query := "turns=20"
				if before != "" {
					args, query = append(args, "--before", before), query+"&before="+url.QueryEscape(before)
				}
				var cli, served page
				r := h.tmag("", args...)
				if r.code != 0 || json.Unmarshal([]byte(r.out), &cli) != nil || cli.Earlier == nil {
					t.Fatalf("read --before %q: %d %s", before, r.code, r.out)
				}
				code, body := call(http.MethodGet, "/v2/read?target="+sidA+"&"+query, "")
				if code != http.StatusOK || json.Unmarshal([]byte(body), &served) != nil || !reflect.DeepEqual(served, cli) {
					t.Fatalf("GET /v2/read?%s: %d %s\nthe command gives %s", query, code, body, r.out)
				}
				return cli
			}
			prompts := func(p page) (first, last string) {
				return p.Turns[0].Prompts[0].Text, p.Turns[len(p.Turns)-1].Prompts[0].Text
			}
			last := read("")
			if first, end := prompts(last); len(last.Turns) != transcript.MaxTurns || !*last.Earlier || first != "turn 3" || end != fmt.Sprintf("turn %d", total-1) {
				t.Fatalf("the last turns: %d, earlier %v, %q to %q", len(last.Turns), *last.Earlier, first, end)
			}
			back := read(last.Turns[0].ID)
			if first, end := prompts(back); len(back.Turns) != 3 || *back.Earlier || first != "turn 0" || end != "turn 2" {
				t.Fatalf("the turns before %s: %d, earlier %v, %q to %q", last.Turns[0].ID, len(back.Turns), *back.Earlier, first, end)
			}
			if first := read(back.Turns[0].ID); len(first.Turns) != 0 || *first.Earlier {
				t.Fatalf("the turns before the first: %+v", first)
			}
			r := h.tmag("", "read", sidA[:8], "--turns", "20", "--before", "nope")
			if r.code != 1 || !strings.Contains(r.out, "no such turn: the transcript of "+sidA+" holds no turn nope") || !strings.Contains(r.out, "next: tmag read") {
				t.Fatalf("read --before a turn it does not hold: %d %s", r.code, r.out)
			}
			if code, body := call(http.MethodGet, "/v2/read?target="+sidA+"&turns=20&before=nope", ""); code != http.StatusUnprocessableEntity || !strings.Contains(body, `"code":"not_found"`) {
				t.Fatalf("GET before a turn it does not hold: %d %s", code, body)
			}
		})
	}
}

// A session started again on its transcript, as a person who starts it
// again or resumes it does, runs turns of ids of their own: read --turns
// gives the turns before and after apart, each with its reply once, though
// both had the same prompt.
func TestReadTurnsOfASessionStartedAgain(t *testing.T) {
	for _, agent := range []string{"claude", "codex", "pi"} {
		t.Run(agent, func(t *testing.T) {
			h := start(t)
			env := map[string]string{"FAKE_SESSION": sidA, "FAKE_HOOKS": "1", "FAKE_TURN_MS": "50"}
			first := h.spawn(h.dir, env, filepath.Join(bin, agent))
			h.waitPane(first, "idle", "process")
			if r := h.tmag("", "send", sidA[:8], "--wait", "hello"); r.code != 0 {
				t.Fatalf("send: %d %s", r.code, r.out)
			}
			h.tmux("send-keys", "-t", first, "/quit", "Enter")
			h.eventually("the session's end", func() bool {
				_, ok := h.sessionOf(sidA)
				return !ok
			})
			again := h.spawn(h.dir, env, filepath.Join(bin, agent))
			h.waitPane(again, "idle", "process")
			if r := h.tmag("", "send", sidA[:8], "--wait", "hello"); r.code != 0 {
				t.Fatalf("send again: %d %s", r.code, r.out)
			}
			r := h.tmag("", "read", sidA[:8], "--turns", "5", "--json")
			var doc struct {
				Turns []transcript.Turn `json:"turns"`
			}
			if r.code != 0 || json.Unmarshal([]byte(r.out), &doc) != nil || len(doc.Turns) != 2 || doc.Turns[0].ID == doc.Turns[1].ID {
				t.Fatalf("read --turns 5: %d %s", r.code, r.out)
			}
			s, _ := h.sessionOf(sidA)
			for i, turn := range doc.Turns {
				if turn.Reply != "answered: hello" || !reflect.DeepEqual(given(t, turn), []transcript.Prompt{{Text: "hello"}}) {
					t.Fatalf("turn %d: %+v", i, turn)
				}
			}
			if doc.Turns[1].ID != s.Turn {
				t.Fatalf("the last turn is %s, the session's %s", doc.Turns[1].ID, s.Turn)
			}
			if r := h.tmag("", "read", sidA[:8], "--last"); r.code != 0 || r.out != "answered: hello\n" {
				t.Fatalf("read --last: %d %q", r.code, r.out)
			}
		})
	}
}

// A turn the main agent ended while background work runs on has its reply:
// read --last gives it as read --turns does, and an agent that asked for it
// in its final message, which that turn answered, reads it, while send
// --wait keeps waiting on the session's state. A turn the main agent still
// runs has no reply yet.
func TestReadLastOnceTheMainAgentEndedItsTurn(t *testing.T) {
	h := start(t)
	f := h.follow()
	pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidB, "FAKE_HOOKS": "1"}, filepath.Join(bin, "claude"))
	h.waitPane(pane, "idle", "process")
	d := h.daemon()
	d.hook(map[string]any{"hook_event_name": "SessionStart", "session_id": sidC, "source": "startup"})
	h.waitSession(sidC, "idle")

	const reply = "answered: background reading the parser"
	if r := d.tool(sidC, "send", sidB[:8], "--wait", "--timeout", "3s", "background reading the parser"); r.code != 4 || !strings.Contains(r.out, "delivered") {
		t.Fatalf("send --wait to a session whose turn left background work: %d %s", r.code, r.out)
	}
	s := h.waitSession(sidB, "working")
	if s.Kind != "background" || len(s.Owes) != 0 || s.Answered == nil || s.Answered.To.Session != sidC || s.Answered.Turn != s.Turn {
		t.Fatalf("a turn that answered and left a subagent running: %+v", s)
	}
	f.agrees(h)
	if r := d.tool(sidC, "wait", "--asked", "--all", "--timeout", "10s"); r.code != 1 || !strings.Contains(r.out, "no agent owes you an answer") {
		t.Fatalf("wait --asked once the turn answered: %d %s", r.code, r.out)
	}
	if r := d.tool(sidC, "read", sidB[:8], "--last"); r.code != 0 || r.out != reply+"\n" {
		t.Fatalf("read --last from the agent that asked: %d %q", r.code, r.out)
	}
	if r := h.tmag("", "read", sidB[:8], "--last"); r.code != 0 || r.out != reply+"\n" {
		t.Fatalf("read --last while background work runs: %d %q", r.code, r.out)
	}
	var doc struct{ Turns []transcript.Turn }
	if r := h.tmag("", "read", sidB[:8], "--turns", "1", "--json"); r.code != 0 || json.Unmarshal([]byte(r.out), &doc) != nil || len(doc.Turns) != 1 || doc.Turns[0].Reply != reply {
		t.Fatalf("read --turns while background work runs: %d %s", r.code, r.out)
	}

	h.tmux("send-keys", "-t", pane, "/done", "Enter")
	h.waitSession(sidB, "idle")
	h.tmux("send-keys", "-t", pane, "sleep", "Enter")
	h.waitSession(sidB, "working")
	if r := h.tmag("", "read", sidB[:8], "--last"); r.code != 3 || !strings.Contains(r.out, "refused (busy)") {
		t.Fatalf("read --last while the main agent runs its turn: %d %s", r.code, r.out)
	}
	h.tmux("send-keys", "-t", pane, "/end", "Enter")
	h.waitSession(sidB, "idle")
	f.agrees(h)
}
