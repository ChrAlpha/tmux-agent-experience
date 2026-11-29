package transcript

import (
	"context"
	"encoding/json"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"
)

// Claude Code 2.1.319: a message to a working session is a queued_command
// attachment, to an idle one a meta entry of a peer; both carry the text in
// the origin's body, and tmag names itself for the person. A background
// task's notice is a prompt of its own origin. Interruption notes and
// compaction summaries are user entries of no origin.
const (
	claudeQueued   = `{"type":"attachment","isSidechain":false,"attachment":{"type":"queued_command","prompt":"<cross-session-message from-name=\"tmag\">\nalso the year\n</cross-session-message>","commandMode":"prompt","origin":{"kind":"peer","from":"unknown","name":"tmag","body":"also the year"}}}`
	claudeTyped    = `{"type":"attachment","isSidechain":false,"attachment":{"type":"queued_command","prompt":"and the month","commandMode":"prompt","origin":{"kind":"human"},"humanTurn":true}}`
	claudeTmagPeer = `{"type":"user","promptId":"p11","isMeta":true,"isSidechain":false,"origin":{"kind":"peer","from":"unknown","name":"claude 1787a44e via tmag","body":"[tmag] From claude 1787a44e, another agent. No answer needed.\nping"},"message":{"role":"user","content":"Another Claude session sent a message:\n<cross-session-message from-name=\"claude 1787a44e via tmag\">\n…"}}`
	claudePong     = `{"type":"assistant","isSidechain":false,"message":{"id":"m5","role":"assistant","content":[{"type":"text","text":"pong"}]}}`
	claudeTask     = `{"type":"user","promptId":"p12","isSidechain":false,"origin":{"kind":"task-notification","producer":"session-task"},"promptSource":"system","message":{"role":"user","content":"<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command \"Sleep\" completed (exit code 0)</summary>\n</task-notification>"}}`
	claudeNoted    = `{"type":"assistant","isSidechain":false,"message":{"id":"m6","role":"assistant","content":[{"type":"text","text":"Noted."}]}}`
	claudeStop     = `{"type":"user","promptId":"p2","isSidechain":false,"message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}`
	claudeBash     = `{"type":"user","promptId":"p3","isSidechain":false,"message":{"role":"user","content":"<bash-input>ls</bash-input>"}}`
	claudeBashOut  = `{"type":"user","promptId":"p3","isSidechain":false,"message":{"role":"user","content":"<bash-stdout>go.mod</bash-stdout><bash-stderr></bash-stderr>"}}`
	claudeLocal    = `{"type":"user","promptId":"p4","isSidechain":false,"message":{"role":"user","content":"<command-name>/model</command-name>"}}`
	claudeLocalOut = `{"type":"user","promptId":"p4","isSidechain":false,"message":{"role":"user","content":"<local-command-stdout>Set model</local-command-stdout>"}}`
	claudeCompact  = `{"type":"user","promptId":"p2","isSidechain":false,"isCompactSummary":true,"isVisibleInTranscriptOnly":true,"message":{"role":"user","content":"This session is being continued from a previous conversation."}}`
)

// Codex 0.167 logs each prompt as a UserMessage item of its turn, a steer
// too.
const (
	codexAsk1  = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t1","item":{"type":"UserMessage","id":"u1","content":[{"type":"text","text":"first","text_elements":[]}]}}}`
	codexAsk2  = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"UserMessage","id":"u2","content":[{"type":"text","text":"second","text_elements":[]}]}}}`
	codexSteer = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"UserMessage","id":"u3","content":[{"type":"text","text":"and quickly","text_elements":[]}]}}}`
	codexRan   = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"CommandExecution","id":"c1","command":["bash","-lc","ls"],"aggregated_output":"UserMessage task_complete","status":"completed","exit_code":0}}}`
)

func turnsOf(t *testing.T, format string, n int, lines ...string) []Turn {
	t.Helper()
	got, err := Turns(context.Background(), write(t, lines...), format, n, false)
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

func TestClaudeTurns(t *testing.T) {
	two := []string{claudePrompt1, claudeReply1, claudeOther, claudePrompt2, claudeThink, claudeLook, claudeTool,
		claudeQueued, claudeTyped, claudeResult, claudeFinalA, claudeFinalB, claudeOther}
	want := []Turn{
		{ID: "p1", Prompts: []Prompt{{Text: "first"}}, Reply: "one"},
		{ID: "p2", Prompts: []Prompt{{Text: "second"}, {Text: "also the year"}, {Text: "and the month"}}, Reply: "Found it.\n\nIt is fine."},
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
	same(t, "a running turn with no text yet", turnsOf(t, ClaudeJSONL, 5, claudePrompt1, claudeReply1, claudePrompt2, claudeTool),
		[]Turn{{ID: "p1", Prompts: []Prompt{{Text: "first"}}, Reply: "one"}, {ID: "p2", Prompts: []Prompt{{Text: "second"}}, Reply: ""}})
	same(t, "no turn", turnsOf(t, ClaudeJSONL, 5, claudeOther), nil)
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

func TestPiTurns(t *testing.T) {
	lines := []string{piHeader, piModel, piSystem, piPrompt1, piReply1, piPrompt2, piCall, piResult, piFinal, piCustom}
	want := []Turn{
		{ID: "73544b94", Prompts: []Prompt{{Text: "first"}}, Reply: "one"},
		{ID: "8525eceb", Prompts: []Prompt{{Text: "second"}}, Reply: "Found it.\n\nIt is fine."},
	}
	same(t, "both turns", turnsOf(t, PiJSONL, 5, lines...), want)
	same(t, "the last turn", turnsOf(t, PiJSONL, 1, lines...), want[1:])
	same(t, "an aborted turn", turnsOf(t, PiJSONL, 1, piHeader, piPrompt1, piReply1, piPrompt2, piAborted),
		[]Turn{{ID: "8525eceb", Prompts: []Prompt{{Text: "second"}}}})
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
	lines = append(lines, `{"type":"assistant","isSidechain":false,"message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"`+long+`"}]}}`)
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
		if _, err := Turns(context.Background(), write(t, claudeOther), ClaudeJSONL, n, false); err == nil {
			t.Errorf("%d turns read", n)
		}
	}
}

// Claude Code 2.1.332 writes each tool use as a block of its own, and its
// result as a user entry of the turn's prompt, is_error when it failed.
const (
	claudeRun     = `{"type":"assistant","isSidechain":false,"message":{"id":"m7","role":"assistant","content":[{"type":"tool_use","id":"u2","name":"Bash","input":{"command":"go test ./...\ngo vet ./...","description":"Run the tests"},"caller":{"type":"direct"}}]}}`
	claudeRunFail = `{"type":"user","promptId":"p2","isSidechain":false,"message":{"role":"user","content":[{"tool_use_id":"u2","type":"tool_result","content":"FAIL","is_error":true}]},"toolUseResult":{"stdout":"FAIL"}}`
	claudeEdit    = `{"type":"assistant","isSidechain":false,"message":{"id":"m8","role":"assistant","content":[{"type":"tool_use","id":"u3","name":"Edit","input":{"file_path":"/w/a.go","old_string":"x","new_string":"y","replace_all":false}}]}}`
	claudeEdited  = `{"type":"user","promptId":"p2","isSidechain":false,"message":{"role":"user","content":[{"tool_use_id":"u3","type":"tool_result","content":"ok","is_error":false}]}}`
	claudeAsk     = `{"type":"assistant","isSidechain":false,"message":{"id":"m9","role":"assistant","content":[{"type":"tool_use","id":"u4","name":"Agent","input":{"description":"Find the callers","prompt":"Find every caller of Turns.","subagent_type":"Explore"}}]}}`
	claudeSideRun = `{"type":"assistant","isSidechain":true,"message":{"id":"s2","role":"assistant","content":[{"type":"tool_use","id":"s9","name":"Grep","input":{"pattern":"Turns("}}]}}`
)

// Codex 0.172 completes an item for each message, command, change and tool
// call of a turn; its final message is the turn's reply.
const (
	codexNote    = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"AgentMessage","id":"a1","content":[{"type":"Text","text":"Checking the tests."}],"phase":"commentary"}}}`
	codexThought = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"Reasoning","id":"r1","summary_text":["hm"],"raw_content":[]}}}`
	codexFailed  = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"CommandExecution","id":"c2","command":["/bin/bash","-lc","go test ./..."],"cwd":"/w","status":"failed","aggregated_output":"FAIL","exit_code":1}}}`
	codexPatch   = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"FileChange","id":"f1","changes":{"/w/b.go":{"type":"update","unified_diff":"@@","move_path":null},"/w/a.go":{"type":"add","unified_diff":"@@","move_path":null}},"status":"completed"}}}`
	codexMcp     = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"McpToolCall","id":"m1","server":"mem","tool":"search","arguments":{"query":"herdr"},"status":"completed","result":{"content":[],"isError":true}}}}`
	codexFinal   = `{"timestamp":"t","type":"event_msg","payload":{"type":"item_completed","turn_id":"t2","item":{"type":"AgentMessage","id":"a2","content":[{"type":"Text","text":"All good."}],"phase":"final_answer"}}}`
	codexDone2b  = `{"timestamp":"t","type":"event_msg","payload":{"type":"task_complete","turn_id":"t2","last_agent_message":"All good."}}`
)

// Pi 1.7.0 calls tools in an assistant message's blocks, and gives each
// result a message of its own.
const (
	piEdit     = `{"type":"message","id":"a1b2c3d4","parentId":"c3d4e5f6","timestamp":"2026-11-10T08:07:05.500Z","message":{"role":"assistant","content":[{"type":"toolCall","id":"call_2","name":"edit","arguments":{"path":"/w/a.go","edits":[]}}],"stopReason":"toolUse","timestamp":1794298025500}}`
	piEditFail = `{"type":"message","id":"b2c3d4e5","parentId":"a1b2c3d4","timestamp":"2026-11-10T08:07:05.600Z","message":{"role":"toolResult","toolCallId":"call_2","toolName":"edit","content":[{"type":"text","text":"no match"}],"isError":true,"timestamp":1794298025600}}`
)

func stepsOf(t *testing.T, format string, n int, lines ...string) []Turn {
	t.Helper()
	got, err := Turns(context.Background(), write(t, lines...), format, n, true)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestClaudeSteps(t *testing.T) {
	got := stepsOf(t, ClaudeJSONL, 5, claudePrompt1, claudeReply1, claudePrompt2, claudeThink, claudeLook, claudeTool, claudeResult,
		claudeQueued, claudeRun, claudeSideRun, claudeRunFail, claudeEdit, claudeEdited, claudeFinalA, claudeFinalB)
	want := []Turn{
		{ID: "p1", Prompts: []Prompt{{Text: "first"}}, Reply: "one"},
		{ID: "p2", Prompts: []Prompt{{Text: "second"}, {Text: "also the year"}}, Reply: "Found it.\n\nIt is fine.", Steps: []Step{
			{Kind: StepMessage, Text: "Let me look."},
			{Kind: StepCommand, Tool: "Bash"},
			{Kind: StepCommand, Tool: "Bash", Subject: "go test ./... …", Failed: true},
			{Kind: StepEdit, Tool: "Edit", Subject: "/w/a.go"},
		}},
	}
	same(t, "a turn's texts on the way and its tools, without the reply or a subagent's", got, want)

	same(t, "a running turn: a tool without its result, after a text that is no reply yet",
		stepsOf(t, ClaudeJSONL, 1, claudePrompt2, claudeLook, claudeRun, claudeRunFail, claudeAsk),
		[]Turn{{ID: "p2", Prompts: []Prompt{{Text: "second"}}, Steps: []Step{
			{Kind: StepMessage, Text: "Let me look."},
			{Kind: StepCommand, Tool: "Bash", Subject: "go test ./... …", Failed: true},
			{Kind: StepTool, Tool: "Agent", Subject: "Find the callers", Open: true},
		}}})

	if got := turnsOf(t, ClaudeJSONL, 1, claudePrompt2, claudeLook, claudeRun, claudeRunFail, claudeFinalA); got[0].Steps != nil {
		t.Errorf("steps read when none were asked for: %+v", got[0].Steps)
	}
}

func TestCodexSteps(t *testing.T) {
	got := stepsOf(t, CodexRollout, 5, codexMeta, codexStarted1, codexAsk1, codexDone1,
		codexStarted2, codexAsk2, codexNote, codexThought, codexRan, codexSteer, codexFailed, codexPatch, codexMcp, codexFinal, codexDone2b)
	want := []Turn{
		{ID: "t1", Prompts: []Prompt{{Text: "first"}}, Reply: "all done"},
		{ID: "t2", Prompts: []Prompt{{Text: "second"}, {Text: "and quickly"}}, Reply: "All good.", Steps: []Step{
			{Kind: StepMessage, Text: "Checking the tests."},
			{Kind: StepCommand, Subject: "ls"},
			{Kind: StepCommand, Subject: "go test ./...", Failed: true},
			{Kind: StepEdit, Subject: "/w/a.go, /w/b.go"},
			{Kind: StepTool, Tool: "mem.search", Subject: "herdr", Failed: true},
		}},
	}
	same(t, "a turn's messages on the way, commands, changes and tools, without its reply or reasoning", got, want)
	// A command of an interrupted turn completes while the next runs, and an
	// item names a turn whose start the rollout does not hold.
	late := strings.ReplaceAll(codexRan, `"turn_id":"t2"`, `"turn_id":"t1"`)
	stray := strings.ReplaceAll(codexRan, `"turn_id":"t2"`, `"turn_id":"t0"`)
	interleaved := []string{codexMeta, codexStarted1, codexAsk1, codexStarted2, codexAsk2, late, stray, codexFailed, codexDone2b}
	same(t, "interleaved turns, each read whole", stepsOf(t, CodexRollout, 5, interleaved...), []Turn{
		{ID: "t1", Prompts: []Prompt{{Text: "first"}}, Steps: []Step{{Kind: StepCommand, Subject: "ls"}}},
		{ID: "t2", Prompts: []Prompt{{Text: "second"}}, Reply: "All good.", Steps: []Step{{Kind: StepCommand, Subject: "go test ./...", Failed: true}}},
	})
	same(t, "interleaved turns, read without steps", turnsOf(t, CodexRollout, 5, interleaved...), []Turn{
		{ID: "t1", Prompts: []Prompt{{Text: "first"}}},
		{ID: "t2", Prompts: []Prompt{{Text: "second"}}, Reply: "All good."},
	})
	// However many turns left a command behind, before the last one ended or
	// after, each turn read is read whole, as a read without steps reads it.
	for _, after := range []bool{false, true} {
		behind := []string{codexMeta}
		for i := range 40 {
			id := "o" + strconv.Itoa(i)
			behind = append(behind, strings.ReplaceAll(codexStarted1, `"t1"`, `"`+id+`"`), strings.ReplaceAll(codexDone1, `"t1"`, `"`+id+`"`))
		}
		behind = append(behind, codexStarted2, codexAsk2, codexFailed)
		if after {
			behind = append(behind, codexDone2b)
		}
		for i := range 40 {
			behind = append(behind, strings.ReplaceAll(codexRan, `"turn_id":"t2"`, `"turn_id":"o`+strconv.Itoa(i)+`"`))
		}
		if !after {
			behind = append(behind, codexDone2b)
		}
		got := stepsOf(t, CodexRollout, MaxTurns, behind...)
		if len(got) != MaxTurns {
			t.Fatalf("after %v, %d turns read", after, len(got))
		}
		if got[MaxTurns-1].ID != "t2" || got[MaxTurns-1].Reply != "All good." || len(got[MaxTurns-1].Steps) != 1 {
			t.Fatalf("after %v, the last turn, after 40 left commands behind: %+v", after, got[len(got)-1])
		}
		for _, o := range got[:MaxTurns-1] {
			if o.Reply != "all done" || len(o.Steps) != 1 || o.Steps[0].Subject != "ls" {
				t.Errorf("after %v, a turn that left its command behind: %+v", after, o)
			}
		}
		for i := range got {
			got[i].Steps = nil
		}
		same(t, "the same turns without steps", turnsOf(t, CodexRollout, MaxTurns, behind...), got)
	}
	same(t, "a running turn shows what it completed",
		stepsOf(t, CodexRollout, 1, codexMeta, codexStarted2, codexAsk2, codexNote, codexFailed),
		[]Turn{{ID: "t2", Prompts: []Prompt{{Text: "second"}}, Steps: []Step{
			{Kind: StepMessage, Text: "Checking the tests."},
			{Kind: StepCommand, Subject: "go test ./...", Failed: true},
		}}})
}

func TestPiSteps(t *testing.T) {
	got := stepsOf(t, PiJSONL, 5, piHeader, piPrompt1, piReply1, piPrompt2, piCall, piResult, piEdit, piEditFail, piFinal, piCustom)
	want := []Turn{
		{ID: "73544b94", Prompts: []Prompt{{Text: "first"}}, Reply: "one"},
		{ID: "8525eceb", Prompts: []Prompt{{Text: "second"}}, Reply: "Found it.\n\nIt is fine.", Steps: []Step{
			{Kind: StepMessage, Text: "Let me look."},
			{Kind: StepCommand, Tool: "bash", Subject: "ls"},
			{Kind: StepEdit, Tool: "edit", Subject: "/w/a.go", Failed: true},
		}},
	}
	same(t, "a turn's texts on the way and its tools", got, want)
	same(t, "a running turn's call without its result, whose text is the reply so far",
		stepsOf(t, PiJSONL, 1, piHeader, piPrompt2, piCall),
		[]Turn{{ID: "8525eceb", Prompts: []Prompt{{Text: "second"}}, Reply: "Let me look.", Steps: []Step{
			{Kind: StepCommand, Tool: "bash", Subject: "ls", Open: true},
		}}})
}

// A subject is one line whatever ends it; a command is a shell's script, or
// another program's words; a change names where a file moved; a tool's name
// is bounded too.
func TestStepSubjects(t *testing.T) {
	for in, want := range map[string]string{
		"first\rsecond":   "first …",
		"first\u2028next": "first …",
		"\n\n  ls -la  ":  "ls -la",
		"one\vtwo":        "one …",
		"a\x1b[2Jb\tc":    "a [2Jb c",
	} {
		if got := line(in); got != want {
			t.Errorf("line(%q) = %q, want %q", in, got, want)
		}
	}
	for raw, want := range map[string]string{
		`["/bin/zsh","-lc","make test"]`: "make test",
		`["python3","-c","print(1)"]`:    "python3 -c print(1)",
		`"git status"`:                   "git status",
	} {
		if got := codexCommand(json.RawMessage(raw)); got != want {
			t.Errorf("codexCommand(%s) = %q, want %q", raw, got, want)
		}
	}
	moved := map[string]json.RawMessage{"/w/old.go": json.RawMessage(`{"type":"update","move_path":"/w/new.go"}`), "/w/a.go": json.RawMessage(`{"type":"add","move_path":null}`)}
	if got := codexFiles(moved); got != "/w/a.go, /w/old.go → /w/new.go" {
		t.Errorf("codexFiles = %q", got)
	}
	long := strings.Repeat("é", maxTool)
	if s := call(long, nil); len(s.Tool) > maxTool || !utf8.ValidString(s.Tool) {
		t.Errorf("a tool's name of %d bytes", len(s.Tool))
	}
	var mcp codexTurn
	if s, _ := mcp.step(codexItem{Type: "McpToolCall", Server: long, Tool: long}); len(s.Tool) > maxTool || !utf8.ValidString(s.Tool) {
		t.Errorf("an MCP tool's name of %d bytes", len(s.Tool))
	}
}

// A reader holds no more of a turn's steps than it keeps, however many come
// between two of its user entries.
func TestStepsHeldWhileReading(t *testing.T) {
	c := claudeTurns{steps: steps{on: true}}
	for i := range 3 * maxSteps {
		c.line([]byte(`{"type":"assistant","isSidechain":false,"message":{"id":"m` + strconv.Itoa(i) + `","role":"assistant","content":[{"type":"tool_use","id":"u` + strconv.Itoa(i) + `","name":"Read","input":{}}]}}`))
		if len(c.since) > maxSteps {
			t.Fatalf("%d steps held after %d", len(c.since), i+1)
		}
	}
	for i := range 3 * maxSteps {
		c.line([]byte(`{"type":"assistant","isSidechain":false,"message":{"id":"mt","role":"assistant","content":[{"type":"text","text":"t` + strconv.Itoa(i) + `"}]}}`))
		if len(c.since) > 2*maxSteps {
			t.Fatalf("%d steps held after %d texts", len(c.since), i+1)
		}
	}
	c.line([]byte(claudePrompt2))
	got, _ := c.end()
	if len(got.Steps) != maxSteps || got.Earlier != 2*maxSteps {
		t.Fatalf("%d steps after %d", len(got.Steps), got.Earlier)
	}
}

// However much a turn did, its steps stay small: the last maxSteps of them,
// the count of those before, a subject on one line and a message cut.
func TestStepsBounds(t *testing.T) {
	lines := []string{claudePrompt2}
	for i := range maxSteps + 10 {
		lines = append(lines, `{"type":"assistant","isSidechain":false,"message":{"id":"m`+strconv.Itoa(i)+`","role":"assistant","content":[{"type":"tool_use","id":"u`+strconv.Itoa(i)+`","name":"Read","input":{"file_path":"/w/`+strconv.Itoa(i)+`"}}]}}`)
	}
	long := strings.Repeat("é", maxStepText)
	lines = append(lines,
		`{"type":"assistant","isSidechain":false,"message":{"id":"mx","role":"assistant","content":[{"type":"text","text":"`+long+`"}]}}`,
		`{"type":"assistant","isSidechain":false,"message":{"id":"my","role":"assistant","content":[{"type":"tool_use","id":"uy","name":"Bash","input":{"command":"`+long+`"}}]}}`,
		`{"type":"assistant","isSidechain":false,"message":{"id":"mz","role":"assistant","content":[{"type":"text","text":"done"}]}}`)
	got := stepsOf(t, ClaudeJSONL, 1, lines...)[0]
	if len(got.Steps) != maxSteps || got.Earlier != 12 || got.Steps[0].Subject != "/w/12" || got.Reply != "done" {
		t.Fatalf("%d steps after %d, the first %+v, the reply %q", len(got.Steps), got.Earlier, got.Steps[0], got.Reply)
	}
	text, cmd := got.Steps[maxSteps-2].Text, got.Steps[maxSteps-1].Subject
	if len(cmd) > maxSubject || !utf8.ValidString(cmd) || !strings.HasSuffix(cmd, "…") {
		t.Errorf("a subject of %d bytes, valid %v", len(cmd), utf8.ValidString(cmd))
	}
	if len(text) > maxStepText || !utf8.ValidString(text) || !strings.HasSuffix(text, "…") {
		t.Errorf("a message of %d bytes, valid %v", len(text), utf8.ValidString(text))
	}
}
