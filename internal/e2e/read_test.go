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
// any state, oldest first: each prompt and the reply read --last gives.
func TestReadTurns(t *testing.T) {
	for _, agent := range []string{"claude", "codex", "pi", "omp"} {
		t.Run(agent, func(t *testing.T) {
			h := start(t)
			pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_HOOKS": "1", "FAKE_TURN_MS": "300"}, filepath.Join(bin, agent))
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
			for _, prompt := range []string{"hello", "line one\nagain"} {
				if r := h.tmag(prompt, "send", h.target(pane), "--wait", "-"); r.code != 0 {
					t.Fatalf("send %q: %d %s", prompt, r.code, r.out)
				}
			}
			s, _ := h.sessionOf(sidA)
			want := []transcript.Turn{
				{ID: "t1", Prompts: []transcript.Prompt{{Text: "hello"}}, Reply: "answered: hello"},
				{ID: s.Turn, Prompts: []transcript.Prompt{{Text: "line one\nagain"}}, Reply: "answered: again"},
			}
			if got := turns("5"); !reflect.DeepEqual(got, want) {
				t.Fatalf("turns:\n got %+v\nwant %+v", got, want)
			}
			if r := h.tmag("", "read", sidA[:8], "--turns", "1"); r.code != 0 || r.out != "> line one\n> again\nanswered: again\n" {
				t.Fatalf("read --turns 1: %d %q", r.code, r.out)
			}

			// --steps tells what each turn did: here, the tools it ran.
			if r := h.tmag("tmag list\ntmag read nobody --last", "send", h.target(pane), "--wait", "-"); r.code != 0 {
				t.Fatalf("send tools: %d %s", r.code, r.out)
			}
			r := h.tmag("", "read", sidA[:8], "--turns", "2", "--steps", "--json")
			var doc struct {
				Turns []transcript.Turn `json:"turns"`
			}
			if r.code != 0 || json.Unmarshal([]byte(r.out), &doc) != nil || len(doc.Turns) != 2 {
				t.Fatalf("read --steps: %d %s", r.code, r.out)
			}
			tool := "Bash"
			switch agent {
			case "codex":
				tool = ""
			case "pi", "omp":
				tool = "bash"
			}
			if got, want := doc.Turns[1].Steps, []transcript.Step{{Kind: transcript.StepCommand, Tool: tool, Subject: "tmag read nobody --last", Failed: true}}; doc.Turns[0].Steps != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("steps: %+v, then %+v; want none, then %+v", doc.Turns[0].Steps, got, want)
			}
			if r := h.tmag("", "read", sidA[:8], "--turns", "1", "--steps"); r.code != 0 || !strings.Contains(r.out, "\n  $ tmag read nobody --last  [failed]\nanswered: tmag read nobody --last\n") {
				t.Fatalf("read --steps: %d %q", r.code, r.out)
			}
			if r := h.tmag("", "read", sidA[:8], "--steps"); r.code != 2 || !strings.Contains(r.out, "--turns") {
				t.Fatalf("--steps without --turns: %d %s", r.code, r.out)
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
