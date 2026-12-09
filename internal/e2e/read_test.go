package e2e

import (
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/ChrAlpha/tmux-agent-experience/internal/transcript"
)

// read --turns gives a session's turns from the agent's own transcript in
// any state, oldest first: each prompt, as it was sent where Claude Code
// folded it as a paste, and the reply read --last gives.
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
					Turns []transcript.Turn `json:"turns"`
				}
				if r.code != 0 || json.Unmarshal([]byte(r.out), &doc) != nil {
					t.Fatalf("read --turns %s: %d %s", n, r.code, r.out)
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
			if got := whole(s.Turn); got.Cut || got.Reply != "answered: "+long || !reflect.DeepEqual(got.Prompts, []transcript.Prompt{{Text: long}}) {
				t.Fatalf("the long turn whole: cut %v, reply %d bytes, %d prompts", got.Cut, len(got.Reply), len(got.Prompts))
			}
			if got := whole("t1"); !reflect.DeepEqual(got, want[0]) {
				t.Fatalf("the first turn whole: %+v", got)
			}
			if r := h.tmag("", "read", sidA[:8], "--turn", "nope"); r.code != 1 || !strings.Contains(r.out, "no such turn: the transcript of "+sidA+" holds no turn nope") ||
				strings.Contains(r.out, "no such agent") || !strings.Contains(r.out, "--turns 20") {
				t.Fatalf("read --turn of no turn: %d %s", r.code, r.out)
			}
			if r := h.tmag("", "read", sidA[:8], "--turn", "t1", "--last"); r.code != 2 {
				t.Fatalf("read --turn --last: %d %s", r.code, r.out)
			}

			// A turn that runs until the test ends: a timed one may end
			// before a slow runner reads it.
			if r := h.tmag("", "send", sidA[:8], "sleep"); r.code != 0 {
				t.Fatalf("send: %d %s", r.code, r.out)
			}
			h.waitSession(sidA, "working")
			if got := turns("1"); len(got) != 1 || !reflect.DeepEqual(got[0].Prompts, []transcript.Prompt{{Text: "sleep"}}) || got[0].Reply != "" {
				t.Fatalf("a running turn: %+v", got)
			}
			if r := h.tmag("", "read", sidA[:8], "--turns", "21"); r.code != 2 || !strings.Contains(r.out, "1 to 20") {
				t.Fatalf("read --turns 21: %d %s", r.code, r.out)
			}
		})
	}
}
