package transcript

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// Claude Code 2.1.319: a message to a working session is a queued_command
// attachment, to an idle one a meta entry of a peer; both carry the text in
// the origin's body, including when the peer is named tmag. A background
// task's notice is a prompt of its own origin. Interruption notes and
// compaction summaries are user entries of no origin.
const (
	claudeQueued   = `{"type":"attachment","isSidechain":false,"attachment":{"type":"queued_command","prompt":"<cross-session-message from-name=\"tmag\">\nalso the year\n</cross-session-message>","commandMode":"prompt","origin":{"kind":"peer","from":"unknown","name":"tmag","body":"also the year"}}}`
	claudeTyped    = `{"type":"attachment","isSidechain":false,"attachment":{"type":"queued_command","prompt":"and the month","commandMode":"prompt","origin":{"kind":"human"},"humanTurn":true}}`
	claudeTmagPeer = `{"type":"user","promptId":"p11","isMeta":true,"isSidechain":false,"origin":{"kind":"peer","from":"unknown","name":"claude 1787a44e via tmag","body":"[tmag] From claude 1787a44e, another agent. No answer needed.\nping"},"message":{"role":"user","content":"Another Claude session sent a message:\n<cross-session-message from-name=\"claude 1787a44e via tmag\">\n…"}}`
	claudePong     = `{"type":"assistant","isSidechain":false,"message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"m5","role":"assistant","content":[{"type":"text","text":"pong"}]}}`
	claudeTask     = `{"type":"user","promptId":"p12","isSidechain":false,"origin":{"kind":"task-notification","producer":"session-task"},"promptSource":"system","message":{"role":"user","content":"<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command \"Sleep\" completed (exit code 0)</summary>\n</task-notification>"}}`
	claudeNoted    = `{"type":"assistant","isSidechain":false,"message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"m6","role":"assistant","content":[{"type":"text","text":"Noted."}]}}`
	claudeStop     = `{"type":"user","promptId":"p2","isSidechain":false,"message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}`
	claudeBash     = `{"type":"user","promptId":"p3","isSidechain":false,"message":{"role":"user","content":"<bash-input>ls</bash-input>"}}`
	claudeBashOut  = `{"type":"user","promptId":"p3","isSidechain":false,"message":{"role":"user","content":"<bash-stdout>go.mod</bash-stdout><bash-stderr></bash-stderr>"}}`
	claudeLocal    = `{"type":"user","promptId":"p4","isSidechain":false,"message":{"role":"user","content":"<command-name>/model</command-name>"}}`
	claudeLocalOut = `{"type":"user","promptId":"p4","isSidechain":false,"message":{"role":"user","content":"<local-command-stdout>Set model</local-command-stdout>"}}`
	claudeCompact  = `{"type":"user","promptId":"p2","isSidechain":false,"isCompactSummary":true,"isVisibleInTranscriptOnly":true,"message":{"role":"user","content":"This session is being continued from a previous conversation."}}`
)

// Claude Code 2.1.337 writes a paste it folded in its prompt box, typed or
// queued, between tags that name it, as tmag send pastes a prompt of four
// lines into an idle session.
const (
	claudePasted       = `{"type":"user","promptId":"p6","isSidechain":false,"origin":{"kind":"human"},"message":{"role":"user","content":"\n\n<pasted_content id=\"d759\">\nnine\nReply with only the word nine.\nNo other text.\nThanks.\n</pasted_content id=\"d759\">\n"}}`
	claudePastedQueued = `{"type":"attachment","isSidechain":false,"attachment":{"type":"queued_command","prompt":"and these:\n\n<pasted_content id=\"d759\">\na\nb\nc\nd\n</pasted_content id=\"d759\">\n","commandMode":"prompt","origin":{"kind":"human"},"humanTurn":true}}`
	claudePastedReply  = `{"type":"assistant","isSidechain":false,"message":{"model":"claude-haiku-5-5","stop_reason":"end_turn","id":"m7","role":"assistant","content":[{"type":"text","text":"nine"}]}}`
)

// Codex 0.167 logs each prompt as a UserMessage item of its turn, a steer
// too.
const (
	codexAsk1  = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t1","item":{"type":"UserMessage","id":"u1","content":[{"type":"text","text":"first","text_elements":[]}]}}}`
	codexAsk2  = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"UserMessage","id":"u2","content":[{"type":"text","text":"second","text_elements":[]}]}}}`
	codexSteer = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"UserMessage","id":"u3","content":[{"type":"text","text":"and quickly","text_elements":[]}]}}}`
	codexRan   = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"CommandExecution","id":"c1","command":["bash","-lc","ls"],"aggregated_output":"UserMessage task_complete","status":"completed","exit_code":0}}}`
)

// at is the time a transcript line gives as s.
func at(s string) time.Time { return when(s) }

func turnsOf(t *testing.T, format string, n int, lines ...string) []Turn {
	t.Helper()
	got, _, err := Turns(context.Background(), write(t, lines...), format, n, "")
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func same(t *testing.T, name string, got, want []Turn) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s:\n got %+v\nwant %+v", name, got, want)
	}
}

func TestClaudePeerNamedTmag(t *testing.T) {
	const peer = `{"type":"user","promptId":"p11","isMeta":true,"origin":{"kind":"peer","name":"tmag","from":"uds:other","verifiedLocal":true,"body":"a native peer"}}`
	same(t, "peer origin survives a display name collision", turnsOf(t, ClaudeJSONL, 1, peer, claudePong), []Turn{{ID: "p11", Prompts: []Prompt{{Text: "a native peer", From: "peer"}}, Reply: "pong"}})
}

func TestClaudeTurns(t *testing.T) {
	two := []string{claudePrompt1, claudeReply1, claudeOther, claudePrompt2, claudeThink, claudeLook, claudeTool,
		claudeQueued, claudeTyped, claudeResult, claudeFinalA, claudeFinalB, claudeOther}
	want := []Turn{
		{ID: "p1", Prompts: []Prompt{{Text: "first"}}, Reply: "one"},
		{ID: "p2", Prompts: []Prompt{{Text: "second"}, {Text: "also the year", From: "peer"}, {Text: "and the month"}}, Reply: "Found it.\n\nIt is fine.",
			Updates: []Update{{Text: "Let me look."}}},
	}
	same(t, "both turns, with what came while the second ran", turnsOf(t, ClaudeJSONL, 5, two...), want)
	same(t, "the last turn", turnsOf(t, ClaudeJSONL, 1, two...), want[1:])

	same(t, "notes and summaries start no turn",
		turnsOf(t, ClaudeJSONL, 5, claudePrompt1, claudeReply1, claudePrompt2, claudeTool, claudeStop, claudeCompact, claudeFinalA),
		[]Turn{{ID: "p1", Prompts: []Prompt{{Text: "first"}}, Reply: "one"}, {ID: "p2", Prompts: []Prompt{{Text: "second"}}, Reply: "Found it."}})

	same(t, "peers' messages, a task's notice, a subagent and other meta entries",
		turnsOf(t, ClaudeJSONL, 5, claudePeer, claudePeerBack, claudeTmagPeer, claudeSide, claudePong, claudeMeta, claudeTask, claudeNoted),
		[]Turn{
			{ID: "p10", Prompts: []Prompt{{From: "peer"}}, Reply: "peer answer"},
			{ID: "p11", Prompts: []Prompt{{Text: "[tmag] From claude 1787a44e, another agent. No answer needed.\nping", From: "peer"}}, Reply: "pong"},
			{ID: "p12", Prompts: []Prompt{{Text: `Background command "Sleep" completed (exit code 0)`, From: "task"}}, Reply: "Noted."},
		})

	same(t, "a turn the agent ran for a shell command, and a local command that is none",
		turnsOf(t, ClaudeJSONL, 5, claudePrompt1, claudeReply1, claudeBash, claudeBashOut, claudeThink, claudeTool, claudeResult, claudeLocal, claudeLocalOut),
		[]Turn{{ID: "p1", Prompts: []Prompt{{Text: "first"}}, Reply: "one"}, {ID: "p3", Prompts: []Prompt{}, Reply: ""}})
	same(t, "a scheduled task's turn, whose messages are not the turn's before",
		turnsOf(t, ClaudeJSONL, 5, claudePrompt1, claudeReply1, claudeScheduled, claudeChecking, claudeCheck, claudeChecked, claudeGreen),
		[]Turn{{ID: "p1", Prompts: []Prompt{{Text: "first"}}, Reply: "one"}, {ID: "p5", Prompts: []Prompt{}, Reply: "The build is green.", Updates: []Update{{Text: "Checking."}}}})
	same(t, "what is recorded under a turn's prompt after it ended",
		turnsOf(t, ClaudeJSONL, 5, claudePrompt1, claudeReply1, claudePrompt2, claudeFinalA, claudeOther, claudeShell, claudeIdleCompact),
		[]Turn{{ID: "p1", Prompts: []Prompt{{Text: "first"}}, Reply: "one"}, {ID: "p2", Prompts: []Prompt{{Text: "second"}}, Reply: "Found it."}})
	same(t, "a running turn with no text yet", turnsOf(t, ClaudeJSONL, 5, claudePrompt1, claudeReply1, claudePrompt2, claudeTool),
		[]Turn{{ID: "p1", Prompts: []Prompt{{Text: "first"}}, Reply: "one"}, {ID: "p2", Prompts: []Prompt{{Text: "second"}}, Reply: ""}})
	same(t, "no turn", turnsOf(t, ClaudeJSONL, 5, claudeOther), []Turn{})
	same(t, "pastes, typed and queued, as they were given",
		turnsOf(t, ClaudeJSONL, 5, claudePasted, claudeTool, claudePastedQueued, claudePastedReply),
		[]Turn{{ID: "p6", Prompts: []Prompt{
			{Text: "nine\nReply with only the word nine.\nNo other text.\nThanks."},
			{Text: "and these:a\nb\nc\nd"},
		}, Reply: "nine"}})
}

// A paste reads as Claude Code shows the prompt it is in: where it stood,
// without its tags or the line breaks they add, and only between a pair of
// tags that name it alike.
func TestUnpasted(t *testing.T) {
	for _, c := range []struct{ name, in, want string }{
		{"a prompt pasted whole", "\n\n<pasted_content id=\"0a9f\">\nA\nB\n</pasted_content id=\"0a9f\">\n", "A\nB"},
		{"typed around it", "look\n\n\n\n<pasted_content id=\"0a9f\">\nA\n</pasted_content id=\"0a9f\">\n\n\nwhy?", "look\n\nA\nwhy?"},
		{"two pastes", "\n\n<pasted_content id=\"0a9f\">\nA\n</pasted_content id=\"0a9f\">\nand\n\n<pasted_content id=\"0a9f\">\nB\n</pasted_content id=\"0a9f\">\n", "AandB"},
		{"a paste that ended a line", "\n\n<pasted_content id=\"0a9f\">\nA\n\n</pasted_content id=\"0a9f\">\n", "A\n"},
		{"an empty paste", "x\n\n<pasted_content id=\"0a9f\">\n\n</pasted_content id=\"0a9f\">\ny", "xy"},
		{"no paste", "plain\ntext\n", "plain\ntext\n"},
		{"tags quoted, of no id Claude Code gives", "<pasted_content id=\"zz\">\nA\n</pasted_content id=\"zz\">", "<pasted_content id=\"zz\">\nA\n</pasted_content id=\"zz\">"},
		{"a paste that names another closing it", "<pasted_content id=\"0a9f\">\nA\n</pasted_content id=\"1b2c\">\n", "<pasted_content id=\"0a9f\">\nA\n</pasted_content id=\"1b2c\">\n"},
		{"an opening tag at the end", "see <pasted_content id=\"0a", "see <pasted_content id=\"0a"},
	} {
		if got := unpasted(c.in); got != c.want {
			t.Errorf("%s: unpasted(%q) = %q, want %q", c.name, c.in, got, c.want)
		}
	}
}

func TestCodexTurns(t *testing.T) {
	lines := []string{codexMeta, codexStarted1, codexAsk1, codexMessage, codexDone1,
		codexStarted2, codexAsk2, codexRan, codexSteer, codexQuoted, codexDone2}
	want := []Turn{
		{ID: "t1", Prompts: []Prompt{{Text: "first"}}, Reply: "all done"},
		{ID: "t2", Prompts: []Prompt{{Text: "second"}, {Text: "and quickly"}}, Reply: ""},
	}
	same(t, "both turns, a steer in the second", turnsOf(t, CodexRollout, 5, lines...), want)
	same(t, "the last turn", turnsOf(t, CodexRollout, 1, lines...), want[1:])
	same(t, "a running turn, and one no prompt started",
		turnsOf(t, CodexRollout, 5, codexMeta, codexStarted1, codexDone1, codexStarted2, codexAsk2),
		[]Turn{{ID: "t1", Prompts: []Prompt{}, Reply: "all done"}, {ID: "t2", Prompts: []Prompt{{Text: "second"}}}})
}

func TestCodexDelegatedPrompts(t *testing.T) {
	output := func(namespace, name, kind, body string) string {
		t.Helper()
		item := map[string]any{"type": "FunctionCallOutput", "namespace": namespace, "name": name, "output": body}
		if kind != "" {
			item["kind"] = kind
		}
		b, err := json.Marshal(item)
		if err != nil {
			t.Fatal(err)
		}
		return `{"type":"event_msg","payload":{"type":"item_completed","turn_id":"t1","item":` + string(b) + `}}`
	}
	const envelope = "<codex_delegation>\n  <source_thread_id>source-task</source_thread_id>\n  <input>Check &lt;x&gt; &amp; &amp;lt;\nplease</input>\n</codex_delegation>"
	const message = "[tmag] From pi s1, another agent. No answer needed.\n<x> &lt;"
	const notice = "[tmag] Notice: pi s1 ended without answering your prompt. No answer needed."
	lines := []string{codexStarted1,
		output("codex_tui", "send_message_to_thread", "delegation", envelope),
		output("codex_tui", "send_message_to_thread", "tool_result", envelope),
		output("other", "send_message_to_thread", "", envelope),
		output("codex_app", "create_thread", "automation", "scheduled task"),
		output("codex_app", "create_thread", "", "ordinary result"),
		codexAsk1,
		output("tmag", "send", "delegation", message),
		output("tmag", "send", "delegation", notice),
		output("tmag", "send", "", notice),
		output("tmag", "send", "", message),
		output("codex_app", "create_thread", "", envelope),
		codexDone1}
	native := Prompt{From: "codex source-task", Text: "Check <x> & &lt;\nplease"}
	peer := Prompt{From: "peer", Text: message}
	own := Prompt{From: "tmag", Text: notice}
	want := Turn{ID: "t1", Prompts: []Prompt{native, {Text: "first"}, peer, own, own, peer, native}, Reply: "all done"}
	same(t, "delegations mixed with user input and tool results", turnsOf(t, CodexRollout, 1, lines...), []Turn{want})
}

func TestPiTurns(t *testing.T) {
	lines := []string{piHeader, piModel, piSystem, piPrompt1, piReply1, piPrompt2, piCall, piResult, piFinal, piCustom}
	want := []Turn{
		{ID: "73544b94", Prompts: []Prompt{{Text: "first", At: at("2026-11-10T08:06:24.190Z")}}, Reply: "one", Since: at("2026-11-10T08:06:24.190Z"), Until: at("2026-11-10T08:06:24.195Z")},
		{ID: "8525eceb", Prompts: []Prompt{{Text: "second", At: at("2026-11-10T08:07:05.271Z")}}, Reply: "Found it.\n\nIt is fine.", Since: at("2026-11-10T08:07:05.271Z"), Until: at("2026-11-10T08:07:06.000Z"),
			Updates: []Update{{Text: "Let me look.", At: at("2026-11-10T08:07:05.300Z")}}},
	}
	same(t, "both turns", turnsOf(t, PiJSONL, 5, lines...), want)
	same(t, "the last turn", turnsOf(t, PiJSONL, 1, lines...), want[1:])
	same(t, "an aborted turn", turnsOf(t, PiJSONL, 1, piHeader, piPrompt1, piReply1, piPrompt2, piAborted),
		[]Turn{{ID: "8525eceb", Prompts: []Prompt{{Text: "second", At: at("2026-11-10T08:07:05.271Z")}}, Since: at("2026-11-10T08:07:05.271Z"), Until: at("2026-11-10T08:07:06.000Z")}})
}

// Whatever the transcript holds, a turn read stays small: its texts are cut
// at a character's boundary, and of many prompts the first and the last ones
// are kept. Last gives the reply whole, as read --last prints it.
func TestTurnsBounds(t *testing.T) {
	long := strings.Repeat("é", maxText)
	lines := []string{`{"type":"user","promptId":"p1","isSidechain":false,"origin":{"kind":"human"},"message":{"role":"user","content":"` + long + `"}}`}
	for i := range maxPrompts + 5 {
		lines = append(lines, `{"type":"attachment","isSidechain":false,"attachment":{"type":"queued_command","prompt":"q`+string(rune('a'+i))+`","origin":{"kind":"human"}}}`)
	}
	lines = append(lines, `{"type":"assistant","isSidechain":false,"message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"m1","role":"assistant","content":[{"type":"text","text":"`+long+`"}]}}`)
	got := turnsOf(t, ClaudeJSONL, 1, lines...)
	if len(got) != 1 {
		t.Fatalf("got %d turns", len(got))
	}
	p := got[0].Prompts
	if len(p) != maxPrompts || p[1].Text != "q"+string(rune('a'+6)) || p[maxPrompts-1].Text != "q"+string(rune('a'+maxPrompts+4)) {
		t.Errorf("prompts kept: %d, %q … %q", len(p), p[1].Text, p[len(p)-1].Text)
	}
	for _, s := range []string{p[0].Text, got[0].Reply} {
		if len(s) > maxText || !utf8.ValidString(s) || !strings.HasSuffix(s, "…") {
			t.Errorf("a text of %d bytes, valid %v", len(s), utf8.ValidString(s))
		}
	}
	if whole, err := Last(context.Background(), write(t, lines...), ClaudeJSONL); err != nil || whole.Reply != long {
		t.Errorf("Last cut the reply to %d bytes, %v", len(whole.Reply), err)
	}
	for _, n := range []int{0, MaxTurns + 1} {
		if _, _, err := Turns(context.Background(), write(t, claudeOther), ClaudeJSONL, n, ""); err == nil {
			t.Errorf("%d turns read", n)
		}
	}
}

// A turn whose reply Turns cut says so, whatever its bytes tell: a reply of
// characters three bytes long ends below the bound, and a reply of the
// bound's length that ends with an ellipsis of its own was not cut. Last
// gives the reply whole, and says nothing cut.
func TestATurnSaysWhenItsReplyWasCut(t *testing.T) {
	turn := func(id, reply string) []string {
		return []string{
			`{"type":"user","promptId":"` + id + `","isSidechain":false,"origin":{"kind":"human"},"message":{"role":"user","content":"go on"}}`,
			`{"type":"assistant","isSidechain":false,"message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"m` + id + `","role":"assistant","content":[{"type":"text","text":"` + reply + `"}]}}`,
		}
	}
	long := strings.Repeat("中", maxText/3+1)
	own := strings.Repeat("a", maxText-len("…")) + "…"
	got := turnsOf(t, ClaudeJSONL, 2, append(turn("p1", long), turn("p2", own)...)...)
	if len(got) != 2 {
		t.Fatalf("got %d turns", len(got))
	}
	if r := got[0].Reply; !got[0].Cut || len(r) >= maxText || !strings.HasSuffix(r, "…") || !utf8.ValidString(r) {
		t.Errorf("a reply cut to %d bytes, cut %v", len(r), got[0].Cut)
	}
	if got[1].Cut || got[1].Reply != own {
		t.Errorf("a reply of %d bytes, cut %v", len(got[1].Reply), got[1].Cut)
	}
	b, err := json.Marshal(got)
	if err != nil || strings.Count(string(b), `"cut":true`) != 1 || strings.Count(string(b), `"cut"`) != 1 {
		t.Errorf("turns as JSON say cut %d times: %v", strings.Count(string(b), `"cut"`), err)
	}
	if whole, err := Last(context.Background(), write(t, turn("p1", long)...), ClaudeJSONL); err != nil || whole.ID != "p1" || whole.Reply != long || whole.Cut {
		t.Errorf("Last gives turn %q, %d bytes, cut %v, %v", whole.ID, len(whole.Reply), whole.Cut, err)
	}
}

// Whole gives any turn the transcript holds by its id, older than the last
// MaxTurns too, with nothing cut, and ErrNoTurn for an id none has.
func TestWholeGivesATurnByItsID(t *testing.T) {
	turn := func(id, prompt, reply string) []string {
		return []string{
			`{"type":"user","promptId":"` + id + `","isSidechain":false,"origin":{"kind":"human"},"message":{"role":"user","content":"` + prompt + `"}}`,
			`{"type":"assistant","isSidechain":false,"message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"m` + id + `","role":"assistant","content":[{"type":"text","text":"` + reply + `"}]}}`,
		}
	}
	long := strings.Repeat("中", maxText/3+1)
	lines := turn("p0", "oldest", "gone")
	lines = append(lines, turn("p1", long, long)...)
	for i := 2; i <= MaxTurns; i++ {
		lines = append(lines, turn(fmt.Sprintf("p%d", i), "go on", "done")...)
	}
	path := write(t, lines...)
	got, err := Whole(context.Background(), path, ClaudeJSONL, "p1")
	if err != nil || got.ID != "p1" || got.Reply != long || got.Cut || len(got.Prompts) != 1 || got.Prompts[0].Text != long {
		t.Errorf("Whole p1 = %q, reply %d bytes, prompts %d, cut %v, %v", got.ID, len(got.Reply), len(got.Prompts), got.Cut, err)
	}
	if got, err := Whole(context.Background(), path, ClaudeJSONL, "p0"); err != nil || got.ID != "p0" || got.Reply != "gone" {
		t.Errorf("a turn older than the last %d: %+v, %v", MaxTurns, got, err)
	}
	if _, err := Whole(context.Background(), path, ClaudeJSONL, "nope"); !errors.Is(err, ErrNoTurn) {
		t.Errorf("a turn the transcript does not hold: %v", err)
	}
	if b, _ := json.Marshal(Turn{ID: "x", Prompts: []Prompt{}}); strings.Contains(string(b), "cut") {
		t.Errorf("a whole turn says cut: %s", b)
	}
}
