package transcript

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"
)

// Lines shaped as Claude Code 2.1.337 writes a turn that works a while: each
// line with its time, a message's blocks on lines of their own that share
// its id, a tool's result between two blocks of one message, a subagent's
// lines beside the turn's, and Claude Code's own lines after it.
const (
	ccPrompt   = `{"type":"user","promptId":"q1","isSidechain":false,"origin":{"kind":"human"},"timestamp":"2026-12-09T10:00:00.000Z","message":{"role":"user","content":"fix the parser"}}`
	ccThink    = `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:00:05.000Z","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","id":"m1","role":"assistant","content":[{"type":"thinking","thinking":"hm"}]}}`
	ccSay1     = `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:00:06.000Z","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","id":"m1","role":"assistant","content":[{"type":"text","text":"I will read parse.go first."}]}}`
	ccTool1    = `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:00:07.000Z","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","id":"m1","role":"assistant","content":[{"type":"tool_use","id":"u1","name":"Read","input":{}}]}}`
	ccResult1  = `{"type":"user","promptId":"q1","isSidechain":false,"timestamp":"2026-12-09T10:00:08.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"u1","content":"ok"}]}}`
	ccTool1b   = `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:00:09.000Z","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","id":"m1","role":"assistant","content":[{"type":"tool_use","id":"u2","name":"Read","input":{}}]}}`
	ccSay1b    = `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:00:09.500Z","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","id":"m1","role":"assistant","content":[{"type":"text","text":"And its test."}]}}`
	ccResult1b = `{"type":"user","promptId":"q1","isSidechain":false,"timestamp":"2026-12-09T10:00:10.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"u2","content":"ok"}]}}`
	ccSide     = `{"type":"assistant","isSidechain":true,"timestamp":"2026-12-09T10:00:30.000Z","message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"s1","role":"assistant","content":[{"type":"text","text":"a subagent's"}]}}`
	ccSay2     = `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:01:00.000Z","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","id":"m2","role":"assistant","content":[{"type":"text","text":"The off-by-one is in the loop:"}]}}`
	ccTool2    = `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:01:01.000Z","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","id":"m2","role":"assistant","content":[{"type":"tool_use","id":"u3","name":"Edit","input":{}}]}}`
	ccResult2  = `{"type":"user","promptId":"q1","isSidechain":false,"timestamp":"2026-12-09T10:01:30.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"u3","content":"ok"}]}}`
	ccFinal    = `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:02:00.000Z","message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"m3","role":"assistant","content":[{"type":"text","text":"Fixed it."}]}}`
	ccDuration = `{"type":"system","subtype":"turn_duration","isSidechain":false,"timestamp":"2026-12-09T10:02:01.000Z","durationMs":121000}`
	ccTitle    = `{"type":"ai-title","aiTitle":"Fix the parser","sessionId":"x"}`
	ccCutOff   = `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:01:40.000Z","message":{"model":"claude-opus-5-5","stop_reason":null,"id":"m4","role":"assistant","content":[{"type":"text","text":"Half of"}]}}`
	ccStopped  = `{"type":"user","promptId":"q1","isSidechain":false,"timestamp":"2026-12-09T10:01:41.000Z","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}`
	ccAPIError = `{"type":"assistant","isSidechain":false,"isApiErrorMessage":true,"timestamp":"2026-12-09T10:01:50.000Z","message":{"model":"<synthetic>","stop_reason":"stop_sequence","id":"0b8b4f9e-2d1c-4c3f-9a51-6f0e1f9d7a10","role":"assistant","content":[{"type":"text","text":"API Error: 529 Overloaded"}]}}`
)

// A Claude Code turn's updates hold the text of each of its messages but the
// reply's, oldest first, each when it wrote its first text: a message whose
// blocks a tool's result split is one, and no subagent's message, nor one
// Claude Code wrote itself, is one. The turn lasts from its prompt to its
// last user or assistant entry.
func TestClaudeUpdates(t *testing.T) {
	head := []string{ccPrompt, ccThink, ccSay1, ccTool1, ccResult1, ccTool1b, ccSay1b, ccResult1b, ccSide, ccSay2, ccTool2}
	say1 := Update{Text: "I will read parse.go first.\n\nAnd its test.", At: at("2026-12-09T10:00:06.000Z")}
	say2 := Update{Text: "The off-by-one is in the loop:", At: at("2026-12-09T10:01:00.000Z")}
	turn := func(reply, until string, updates ...Update) []Turn {
		return []Turn{{ID: "q1", Prompts: []Prompt{{Text: "fix the parser", At: at("2026-12-09T10:00:00.000Z")}}, Reply: reply,
			Since: at("2026-12-09T10:00:00.000Z"), Until: at(until), Updates: updates}}
	}
	same(t, "an ended turn", turnsOf(t, ClaudeJSONL, 5, append(head, ccResult2, ccFinal, ccDuration, ccTitle)...),
		turn("Fixed it.", "2026-12-09T10:02:00.000Z", say1, say2))
	same(t, "a turn that runs a tool", turnsOf(t, ClaudeJSONL, 5, append(head, ccResult2)...),
		turn("", "2026-12-09T10:01:30.000Z", say1, say2))
	same(t, "a turn whose last message calls a tool", turnsOf(t, ClaudeJSONL, 5, head...),
		turn("", "2026-12-09T10:01:01.000Z", say1, say2))
	same(t, "a turn an interrupt cut off", turnsOf(t, ClaudeJSONL, 5, append(head, ccResult2, ccCutOff, ccStopped)...),
		turn("", "2026-12-09T10:01:41.000Z", say1, say2, Update{Text: "Half of", At: at("2026-12-09T10:01:40.000Z")}))
	same(t, "a turn an API error ended", turnsOf(t, ClaudeJSONL, 5, append(head, ccResult2, ccAPIError)...),
		turn("", "2026-12-09T10:01:50.000Z", say1, say2))
	same(t, "a turn of its prompt alone", turnsOf(t, ClaudeJSONL, 5, ccPrompt),
		turn("", "2026-12-09T10:00:00.000Z"))
}

// What a turn is given while it runs has the time it was given, which says
// where it stands among what the agent wrote: in Claude Code a prompt that
// waited for the turn's next step, in Codex a prompt or another thread's
// message that steers it.
func TestPromptsMidTurnSayWhen(t *testing.T) {
	const (
		asks  = `{"type":"attachment","isSidechain":false,"timestamp":"2026-12-09T10:00:40.000Z","attachment":{"type":"queued_command","prompt":"and its docs","origin":{"kind":"human"}}}`
		peers = `{"type":"user","promptId":"q1","isSidechain":false,"isMeta":true,"origin":{"kind":"peer"},"timestamp":"2026-12-09T10:00:50.000Z","message":{"role":"user","content":"ping"}}`
	)
	got := turnsOf(t, ClaudeJSONL, 1, ccPrompt, ccSay1, ccTool1, ccResult1, asks, peers, ccSay2)
	want := []Prompt{
		{Text: "fix the parser", At: at("2026-12-09T10:00:00.000Z")},
		{Text: "and its docs", At: at("2026-12-09T10:00:40.000Z")},
		{Text: "ping", From: "peer", At: at("2026-12-09T10:00:50.000Z")},
	}
	if len(got) != 1 || !reflect.DeepEqual(got[0].Prompts, want) {
		t.Errorf("Claude Code's:\n got %+v\nwant %+v", got, want)
	}

	steer := strings.NewReplacer("10:00:00.100Z", "10:00:40.000Z", "fix the parser", "and its docs").Replace(cxAsk1)
	sends := `{"timestamp":"2026-12-09T10:00:50.000Z","type":"event_msg","payload":{"type":"item_completed","turn_id":"x1","item":{"type":"FunctionCallOutput","namespace":"tmag","name":"send","output":"ping"}}}`
	want[0].At = at("2026-12-09T10:00:00.100Z")
	got = turnsOf(t, CodexRollout, 1, codexMeta, cxStarted1, cxAsk1, cxNote1, steer, sends, cxNote2)
	if len(got) != 1 || !reflect.DeepEqual(got[0].Prompts, want) {
		t.Errorf("Codex's:\n got %+v\nwant %+v", got, want)
	}
}

// pb is a protocol buffer message, built a field at a time.
type pb []byte

func (b pb) varint(n, v uint64) pb { return binary.AppendUvarint(binary.AppendUvarint(b, n<<3), v) }

func (b pb) bytes(n uint64, v []byte) pb {
	return append(binary.AppendUvarint(binary.AppendUvarint(b, n<<3|2), uint64(len(v))), v...)
}

// signature is a thinking block's signature as Claude Code 2.1.337 writes
// it: a message whose field 2 holds one whose field 1 holds kind, a message
// whose field 8 names the block's kind, among other fields of the API's.
func signature(kind pb) pb {
	opaque := func(n int) []byte { return bytes.Repeat([]byte{0xa5}, n) }
	inner := pb{}.bytes(1, kind).bytes(2, opaque(12)).bytes(3, opaque(12)).bytes(4, opaque(48)).bytes(5, opaque(64))
	return pb{}.varint(1, 4).bytes(2, inner).varint(3, 1)
}

// kind is the message in a signature that names its block's kind.
func kind(name string) pb {
	return pb{}.varint(1, 20).varint(3, 2).varint(7, 1).bytes(8, []byte(name))
}

// signed is a signature as a transcript holds it, in standard base64.
func signed(b pb) string { return base64.StdEncoding.EncodeToString(b) }

// ccBlock is a line of block, a block of message id written at at, as
// Claude Code 2.1.337 writes an assistant message's blocks.
func ccBlock(id, at, stop, block string) string {
	return `{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T` + at + `Z","thinkingDisplay":"updates","message":{"model":"claude-opus-5-5","stop_reason":"` +
		stop + `","id":"` + id + `","role":"assistant","content":[` + block + `]}}`
}

func ccThinking(thinking, sig string) string {
	b, _ := json.Marshal(map[string]string{"type": "thinking", "thinking": thinking, "signature": sig})
	return string(b)
}

func ccText(text string) string {
	b, _ := json.Marshal(map[string]string{"type": "text", "text": text})
	return string(b)
}

// A thinking block Claude Code shows as text, the model's narration, is an
// update of its message, before the message's text, at the time of its first
// narration block; the blocks of one message join whatever comes between
// them. The narration of the message that ends the turn is an update too,
// and no part of the reply. A thinking block that is no narration is
// nothing: reasoning, which comes back empty, and the thinking of a model
// whose signature names no narration, such as a summary or a gateway's.
func TestClaudeNarration(t *testing.T) {
	narrated := signed(signature(kind("narration")))
	result := func(id, at string) string {
		return `{"type":"user","promptId":"q1","isSidechain":false,"timestamp":"2026-12-09T` + at + `Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"` + id + `","content":"ok"}]}}`
	}
	tool := func(id string) string { return `{"type":"tool_use","id":"` + id + `","name":"Read","input":{}}` }
	head := []string{
		ccPrompt,
		ccBlock("m1", "10:00:04.000", "tool_use", ccThinking("  I will read parse.go first.\n\n", narrated)),
		ccBlock("m1", "10:00:05.000", "tool_use", ccThinking("", signed(signature(kind("thinking"))))),
		ccBlock("m1", "10:00:05.500", "tool_use", ccThinking(" \n", narrated)),
		ccBlock("m1", "10:00:06.000", "tool_use", ccText("Reading it.")),
		ccBlock("m1", "10:00:07.000", "tool_use", tool("u1")),
		result("u1", "10:00:08.000"),
		ccBlock("m1", "10:00:09.000", "tool_use", ccThinking("And its test.", narrated)),
		ccBlock("m1", "10:00:09.500", "tool_use", tool("u2")),
		result("u2", "10:00:10.000"),
		ccBlock("m2", "10:01:00.000", "tool_use", ccThinking("Summing up.", signed(signature(kind("summary"))))),
		ccBlock("m2", "10:01:00.100", "tool_use", `{"type":"thinking","thinking":"Reasoning of a gateway's model."}`),
		ccBlock("m2", "10:01:00.200", "tool_use", ccThinking("Reasoning of another.", "not base64!")),
		ccBlock("m2", "10:01:00.300", "tool_use", ccThinking("Cut short.", signed(signature(kind("narration"))[:20]))),
		ccBlock("m2", "10:01:01.000", "tool_use", ccText("The off-by-one is in the loop:")),
		ccBlock("m2", "10:01:02.000", "tool_use", tool("u3")),
		result("u3", "10:01:30.000"),
	}
	end := []string{
		ccBlock("m3", "10:01:59.000", "end_turn", ccThinking("The tests pass.", narrated)),
		ccBlock("m3", "10:02:00.000", "end_turn", ccText("Fixed it.")),
	}
	updates := []Update{
		{Text: "I will read parse.go first.\n\nAnd its test.", At: at("2026-12-09T10:00:04.000Z")},
		{Text: "Reading it.", At: at("2026-12-09T10:00:06.000Z")},
		{Text: "The off-by-one is in the loop:", At: at("2026-12-09T10:01:01.000Z")},
	}
	turn := func(reply, until string, updates ...Update) []Turn {
		return []Turn{{ID: "q1", Prompts: []Prompt{{Text: "fix the parser", At: at("2026-12-09T10:00:00.000Z")}}, Reply: reply,
			Since: at("2026-12-09T10:00:00.000Z"), Until: at(until), Updates: updates}}
	}
	same(t, "a running turn", turnsOf(t, ClaudeJSONL, 5, head...), turn("", "2026-12-09T10:01:30.000Z", updates...))
	same(t, "an ended turn", turnsOf(t, ClaudeJSONL, 5, append(head, end...)...),
		turn("Fixed it.", "2026-12-09T10:02:00.000Z", append(updates, Update{Text: "The tests pass.", At: at("2026-12-09T10:01:59.000Z")})...))
	if got := last(t, ClaudeJSONL, append(head, end...)...); got != (reply{"q1", "Fixed it."}) {
		t.Errorf("Last gives %+v", got)
	}

	alone := []string{
		ccPrompt,
		ccBlock("m1", "10:00:04.000", "tool_use", ccThinking("Looking at parse.go.", narrated)),
		ccBlock("m1", "10:00:05.000", "tool_use", tool("u1")),
		result("u1", "10:00:06.000"),
		ccBlock("m2", "10:00:30.000", "end_turn", ccText("Fixed it.")),
	}
	same(t, "a turn whose only words on its way are narration", turnsOf(t, ClaudeJSONL, 5, alone...),
		turn("Fixed it.", "2026-12-09T10:00:30.000Z", Update{Text: "Looking at parse.go.", At: at("2026-12-09T10:00:04.000Z")}))
}

// A thinking block is narration as Claude Code 2.1.337 tells: its thinking
// is not blank, and its signature, in standard base64, reads whole as a
// message whose last length-delimited field 2 reads whole as one whose last
// length-delimited field 1 reads whole as one whose last length-delimited
// field 8 is "narration". Fields of every other wire type it knows are
// skipped; any other wire type, or a value cut short, reads as no message.
func TestNarration(t *testing.T) {
	sig := signature(kind("narration"))
	inner := func(name string) []byte {
		return pb{}.bytes(1, kind(name))
	}
	with := func(b pb, more ...byte) string { return signed(append(bytes.Clone(b), more...)) }
	for _, c := range []struct {
		name, thinking, signature string
		want                      bool
	}{
		{"narration", "On it.", signed(sig), true},
		{"blank narration", " \n\t", signed(sig), false},
		{"reasoning", "On it.", signed(signature(kind("thinking"))), false},
		{"a summary", "On it.", signed(signature(kind("summary"))), false},
		{"no signature", "On it.", "", false},
		{"not base64", "On it.", "not base64!", false},
		{"fields of 64 and 32 bits", "On it.", with(sig, 0x49, 1, 2, 3, 4, 5, 6, 7, 8, 0x55, 1, 2, 3, 4), true},
		{"the last field 2 is narration", "On it.", signed(pb{}.bytes(2, inner("summary")).bytes(2, inner("narration"))), true},
		{"the last field 2 is not", "On it.", signed(pb{}.bytes(2, inner("narration")).bytes(2, inner("summary"))), false},
		{"a field 2 that is a varint", "On it.", signed(pb{}.bytes(2, inner("narration")).varint(2, 7)), true},
		{"the kind in another field", "On it.", signed(pb{}.bytes(2, pb{}.bytes(1, pb{}.bytes(9, []byte("narration"))))), false},
		{"a group", "On it.", with(sig, 0x0b, 0x0c), false},
		{"wire type 6", "On it.", with(sig, 0x0e), false},
		{"wire type 7", "On it.", with(sig, 0x0f), false},
		{"a length past the end", "On it.", with(sig, 0x12, 0x05, 'a'), false},
		{"a key with no value", "On it.", with(sig, 0x08), false},
		{"a key cut short", "On it.", with(sig, 0x80), false},
		{"a varint too long", "On it.", with(sig, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01), false},
		{"64 bits cut short", "On it.", with(sig, 0x09, 1, 2, 3), false},
		{"32 bits cut short", "On it.", with(sig, 0x0d, 1), false},
		{"a kind that does not read whole", "On it.", signed(signature(append(kind("narration"), 0x0f))), false},
		{"a field 2 that does not read whole", "On it.", signed(pb{}.bytes(2, append(inner("narration"), 0x0f))), false},
	} {
		if got := narration(c.thinking, c.signature); got != c.want {
			t.Errorf("%s: narration = %v, want %v", c.name, got, c.want)
		}
	}
}

// Lines shaped as Codex 0.174 writes a turn that works a while: each event
// with its time and its turn, the agent's messages on the way in the
// commentary phase, its last in final_answer, and lines of no turn between.
const (
	cxStarted1 = `{"timestamp":"2026-12-09T10:00:00.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"x1","model_context_window":258400}}`
	cxAsk1     = `{"timestamp":"2026-12-09T10:00:00.100Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"th","turn_id":"x1","item":{"type":"UserMessage","id":"i1","content":[{"type":"text","text":"fix the parser","text_elements":[]}]}}}`
	cxNote1    = `{"timestamp":"2026-12-09T10:00:10.000Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"th","turn_id":"x1","item":{"type":"AgentMessage","id":"i2","content":[{"type":"Text","text":"Reading the code."}],"phase":"commentary"}}}`
	cxMessage  = `{"timestamp":"2026-12-09T10:00:10.000Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Reading the code."}],"phase":"commentary"}}`
	cxRan1     = `{"timestamp":"2026-12-09T10:00:20.000Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"th","turn_id":"x1","item":{"type":"CommandExecution","id":"i3","command":["bash","-lc","go test ./..."],"aggregated_output":"ok","status":"completed","exit_code":0}}}`
	cxTokens   = `{"timestamp":"2026-12-09T10:00:21.000Z","type":"event_msg","payload":{"type":"token_count","info":null}}`
	cxNote2    = `{"timestamp":"2026-12-09T10:01:00.000Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"th","turn_id":"x1","item":{"type":"AgentMessage","id":"i4","content":[{"type":"Text","text":"Running the tests."}],"phase":"commentary"}}}`
	cxPhaseNot = `{"timestamp":"2026-12-09T10:01:10.000Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"th","turn_id":"x1","item":{"type":"AgentMessage","id":"i5","content":[{"type":"Text","text":"no phase"}]}}}`
	cxFinal    = `{"timestamp":"2026-12-09T10:02:00.000Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"th","turn_id":"x1","item":{"type":"AgentMessage","id":"i6","content":[{"type":"Text","text":"All green."}],"phase":"final_answer"}}}`
	cxDone1    = `{"timestamp":"2026-12-09T10:02:00.500Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"x1","last_agent_message":"All green."}}`
	cxAborted1 = `{"timestamp":"2026-12-09T10:01:20.000Z","type":"event_msg","payload":{"type":"turn_aborted","turn_id":"x1","reason":"interrupted"}}`
	cxStarted2 = `{"timestamp":"2026-12-09T10:03:00.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"x2","model_context_window":258400}}`
	cxAsk2     = `{"timestamp":"2026-12-09T10:03:00.100Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"th","turn_id":"x2","item":{"type":"UserMessage","id":"i7","content":[{"type":"text","text":"and the docs","text_elements":[]}]}}}`
	cxNote3    = `{"timestamp":"2026-12-09T10:03:10.000Z","type":"event_msg","payload":{"type":"item_completed","thread_id":"th","turn_id":"x2","item":{"type":"AgentMessage","id":"i8","content":[{"type":"Text","text":"Updating the docs."}],"phase":"commentary"}}}`
	cxDone2    = `{"timestamp":"2026-12-09T10:04:00.000Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"x2","last_agent_message":"Done."}}`
)

// A Codex turn's updates are its AgentMessage items of the commentary
// phase, oldest first, each at its line's time; the turn lasts from its
// start to the last event that names it, its end or an item of it that
// completed after the next turn began.
func TestCodexUpdates(t *testing.T) {
	note1 := Update{Text: "Reading the code.", At: at("2026-12-09T10:00:10.000Z")}
	note2 := Update{Text: "Running the tests.", At: at("2026-12-09T10:01:00.000Z")}
	x1 := Turn{ID: "x1", Prompts: []Prompt{{Text: "fix the parser", At: at("2026-12-09T10:00:00.100Z")}}, Reply: "All green.",
		Since: at("2026-12-09T10:00:00.000Z"), Until: at("2026-12-09T10:02:00.500Z"), Updates: []Update{note1, note2}}
	ended := []string{codexMeta, cxStarted1, cxAsk1, cxNote1, cxMessage, cxRan1, cxTokens, cxNote2, cxPhaseNot, cxFinal, cxDone1}
	same(t, "an ended turn", turnsOf(t, CodexRollout, 5, ended...), []Turn{x1})

	running := x1
	running.Reply, running.Until = "", at("2026-12-09T10:01:10.000Z")
	same(t, "a running turn", turnsOf(t, CodexRollout, 5, ended[:len(ended)-2]...), []Turn{running})

	// An item of an interrupted turn completes while the next one runs, and
	// an item names a turn whose start the rollout does not hold.
	late := strings.ReplaceAll(cxNote2, "10:01:00.000Z", "10:03:30.000Z")
	stray := strings.ReplaceAll(cxNote3, `"turn_id":"x2"`, `"turn_id":"x0"`)
	aborted := x1
	aborted.Reply, aborted.Until = "", at("2026-12-09T10:03:30.000Z")
	aborted.Updates = []Update{note1, {Text: "Running the tests.", At: at("2026-12-09T10:03:30.000Z")}}
	x2 := Turn{ID: "x2", Prompts: []Prompt{{Text: "and the docs", At: at("2026-12-09T10:03:00.100Z")}}, Reply: "Done.", Since: at("2026-12-09T10:03:00.000Z"), Until: at("2026-12-09T10:04:00.000Z"),
		Updates: []Update{{Text: "Updating the docs.", At: at("2026-12-09T10:03:10.000Z")}}}
	interleaved := []string{codexMeta, cxStarted1, cxAsk1, cxNote1, cxAborted1, cxStarted2, cxAsk2, cxNote3, late, stray, cxDone2}
	same(t, "interleaved turns, each read whole", turnsOf(t, CodexRollout, 5, interleaved...), []Turn{aborted, x2})
	same(t, "the last of them", turnsOf(t, CodexRollout, 1, interleaved...), []Turn{x2})
	if got, err := Whole(context.Background(), write(t, interleaved...), CodexRollout, "x1"); err != nil || !equal(got, aborted) {
		t.Errorf("the interrupted turn whole: %+v, %v", got, err)
	}

	// However many turns left an update behind, before the last one ended or
	// after, each turn read is read whole.
	for _, after := range []bool{false, true} {
		behind := []string{codexMeta}
		for i := range 40 {
			id := fmt.Sprintf("o%d", i)
			behind = append(behind, strings.ReplaceAll(codexStarted1, `"t1"`, `"`+id+`"`), strings.ReplaceAll(codexDone1, `"t1"`, `"`+id+`"`))
		}
		behind = append(behind, cxStarted2, cxAsk2)
		if after {
			behind = append(behind, cxDone2)
		}
		for i := range 40 {
			behind = append(behind, strings.ReplaceAll(cxNote1, `"turn_id":"x1"`, fmt.Sprintf(`"turn_id":"o%d"`, i)))
		}
		if !after {
			behind = append(behind, cxDone2)
		}
		got := turnsOf(t, CodexRollout, MaxTurns, behind...)
		if len(got) != MaxTurns || got[MaxTurns-1].ID != "x2" || got[MaxTurns-1].Reply != "Done." || len(got[MaxTurns-1].Updates) != 0 {
			t.Fatalf("after %v, %d turns, the last %+v", after, len(got), got[len(got)-1])
		}
		for _, o := range got[:MaxTurns-1] {
			if o.Reply != "all done" || len(o.Updates) != 1 || o.Updates[0] != note1 {
				t.Errorf("after %v, a turn that left its update behind: %+v", after, o)
			}
		}
	}
}

// Pi 1.7.0 writes an assistant message whole: one that calls a tool, its
// text with its toolCall blocks and the stop reason toolUse, is an update,
// and the turn's reply is its last message's text once that message ends
// the turn. While the turn runs, its reply is "".
func TestPiUpdates(t *testing.T) {
	second := Turn{ID: "8525eceb", Prompts: []Prompt{{Text: "second", At: at("2026-11-10T08:07:05.271Z")}}, Since: at("2026-11-10T08:07:05.271Z"),
		Updates: []Update{{Text: "Let me look.", At: at("2026-11-10T08:07:05.300Z")}}}
	running := second
	running.Until = at("2026-11-10T08:07:05.300Z")
	same(t, "a turn whose last message calls a tool", turnsOf(t, PiJSONL, 1, piHeader, piPrompt1, piReply1, piPrompt2, piCall), []Turn{running})
	running.Until = at("2026-11-10T08:07:05.400Z")
	same(t, "a turn that runs a tool", turnsOf(t, PiJSONL, 1, piHeader, piPrompt1, piReply1, piPrompt2, piCall, piResult), []Turn{running})
	if got := last(t, PiJSONL, piHeader, piPrompt1, piReply1, piPrompt2, piCall, piResult); got.text != "" {
		t.Errorf("a running turn's reply: %q", got.text)
	}
	// A message after the one that calls a tool, which calls none and says
	// nothing, ends the turn without a reply.
	quiet := strings.ReplaceAll(strings.ReplaceAll(piFinal, `[{"type":"text","text":"Found it."},{"type":"text","text":"It is fine."}]`, `[{"type":"thinking","thinking":"done"}]`), "d4e5f6a7", "a7b8c9d0")
	ended := second
	ended.Until = at("2026-11-10T08:07:06.000Z")
	same(t, "a turn that ended saying nothing", turnsOf(t, PiJSONL, 1, piHeader, piPrompt2, piCall, piResult, quiet), []Turn{ended})
	ended.Reply = "Found it.\n\nIt is fine."
	same(t, "a turn that ended with a reply", turnsOf(t, PiJSONL, 1, piHeader, piPrompt2, piCall, piResult, piFinal, piCustom), []Turn{ended})
}

// Lines shaped as oh-my-pi 18.18.6 writes its session file: a title line
// with no time before the header, entries of its own between the messages
// (a model_usage after each assistant message, with its stop reason, and a
// title_change), and messages as Pi writes them, with fields of its own.
const (
	ompTitle   = `{"type":"title","title":"List the files"}`
	ompHeader  = `{"type":"session","version":3,"id":"01a258cd-c8ab-7453-a84e-735fc4c734d9","timestamp":"2026-12-09T03:17:20.000Z","cwd":"/w"}`
	ompLevel   = `{"type":"thinking_level_change","id":"0b1c2d3e","parentId":null,"timestamp":"2026-12-09T03:17:20.010Z","thinkingLevel":null,"configured":null}`
	ompPrompt  = `{"type":"message","id":"9b3b9897","parentId":"0b1c2d3e","timestamp":"2026-12-09T03:17:22.261Z","message":{"role":"user","content":[{"type":"text","text":"list the files here"}],"timestamp":1796786242261}}`
	ompCall    = `{"type":"message","id":"1c2d3e4f","parentId":"9b3b9897","timestamp":"2026-12-09T03:17:22.870Z","message":{"role":"assistant","content":[{"type":"text","text":"Let me look at the directory first."},{"type":"toolCall","id":"call_1","name":"ls","arguments":{}}],"stopReason":"toolUse","timestamp":1796786242870}}`
	ompResult  = `{"type":"message","id":"2d3e4f5a","parentId":"1c2d3e4f","timestamp":"2026-12-09T03:17:22.900Z","message":{"role":"toolResult","toolCallId":"call_1","toolName":"ls","content":[{"type":"text","text":"notes.txt"}],"isError":false,"timestamp":1796786242900}}`
	ompUsage1  = `{"type":"model_usage","id":"3e4f5a6b","parentId":"2d3e4f5a","timestamp":"2026-12-09T03:17:22.910Z","api":"openai-completions","provider":"local","model":"fake-model","usage":{"input":10,"output":5},"stopReason":"toolUse"}`
	ompFinal   = `{"type":"message","id":"4f5a6b7c","parentId":"3e4f5a6b","timestamp":"2026-12-09T03:17:23.224Z","message":{"role":"assistant","content":[{"type":"text","text":"The directory holds notes.txt."}],"stopReason":"stop","timestamp":1796786243224}}`
	ompUsage2  = `{"type":"model_usage","id":"5a6b7c8d","parentId":"4f5a6b7c","timestamp":"2026-12-09T03:17:23.230Z","api":"openai-completions","provider":"local","model":"fake-model","usage":{"input":20,"output":5},"stopReason":"stop"}`
	ompRetitle = `{"type":"title_change","id":"6b7c8d9e","parentId":"5a6b7c8d","timestamp":"2026-12-09T03:17:23.300Z","title":"List the files","source":"auto"}`
)

// oh-my-pi's session file reads as Pi's: its entries of its own are no
// messages, so they neither end a turn nor make it last longer.
func TestOhMyPiUpdates(t *testing.T) {
	running := Turn{ID: "9b3b9897", Prompts: []Prompt{{Text: "list the files here", At: at("2026-12-09T03:17:22.261Z")}}, Since: at("2026-12-09T03:17:22.261Z"), Until: at("2026-12-09T03:17:22.900Z"),
		Updates: []Update{{Text: "Let me look at the directory first.", At: at("2026-12-09T03:17:22.870Z")}}}
	head := []string{ompTitle, ompHeader, ompLevel, piCustom, ompPrompt, piCustom, ompCall, piCustom, ompResult, ompUsage1}
	same(t, "a turn that runs a tool", turnsOf(t, PiJSONL, 1, head...), []Turn{running})
	ended := running
	ended.Reply, ended.Until = "The directory holds notes.txt.", at("2026-12-09T03:17:23.224Z")
	same(t, "a turn that ended", turnsOf(t, PiJSONL, 1, append(head, ompFinal, ompUsage2, ompUsage2, ompRetitle)...), []Turn{ended})
}

// However much a turn wrote on its way, Turns gives its last updates, each
// cut, which it says, and counts those it left out; Bound does the same to a declared
// agent's turns, counting on from what the agent left out itself. Whole
// gives every update whole.
func TestUpdatesBounds(t *testing.T) {
	long := strings.Repeat("é", maxUpdate)
	lines := []string{ccPrompt}
	for i := range maxUpdates + 5 {
		lines = append(lines,
			fmt.Sprintf(`{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:00:%02d.000Z","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","id":"m%d","role":"assistant","content":[{"type":"text","text":"%d %s"}]}}`, i, i, i, long),
			fmt.Sprintf(`{"type":"user","promptId":"q1","isSidechain":false,"timestamp":"2026-12-09T10:00:%02d.500Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"u%d","content":"ok"}]}}`, i, i))
	}
	got := turnsOf(t, ClaudeJSONL, 1, lines...)
	if len(got) != 1 || len(got[0].Updates) != maxUpdates || got[0].EarlierUpdates != 5 {
		t.Fatalf("a turn of %d updates gives %d, %d earlier", maxUpdates+5, len(got[0].Updates), got[0].EarlierUpdates)
	}
	for i, u := range got[0].Updates {
		if !strings.HasPrefix(u.Text, fmt.Sprintf("%d ", i+5)) || len(u.Text) > maxUpdate || !utf8.ValidString(u.Text) || !strings.HasSuffix(u.Text, "…") || !u.Cut ||
			u.At != at(fmt.Sprintf("2026-12-09T10:00:%02d.000Z", i+5)) {
			t.Errorf("update %d: %d bytes, cut %v, at %v", i, len(u.Text), u.Cut, u.At)
		}
	}
	whole, err := Whole(context.Background(), write(t, lines...), ClaudeJSONL, "q1")
	if err != nil || len(whole.Updates) != maxUpdates+5 || whole.EarlierUpdates != 0 || whole.Updates[0].Text != "0 "+long || whole.Updates[0].Cut {
		t.Errorf("the turn whole: %d updates, %d earlier, %v", len(whole.Updates), whole.EarlierUpdates, err)
	}
	declared := Turn{ID: "d1", Updates: make([]Update, maxUpdates+2), EarlierUpdates: 3}
	declared.Updates[maxUpdates+1].Text = long + long
	if b := Bound(declared); len(b.Updates) != maxUpdates || b.EarlierUpdates != 5 || len(b.Updates[maxUpdates-1].Text) > maxUpdate ||
		!b.Updates[maxUpdates-1].Cut || b.Updates[0].Cut {
		t.Errorf("a declared agent's turn bound: %d updates, %d earlier", len(b.Updates), b.EarlierUpdates)
	}
}

// Turns before one page back through a transcript by turn id, each page the
// turns before the oldest of the last, until a page holds the first turn and
// says no turn is earlier; an id the transcript holds no turn of is
// ErrNoTurn. Whole gives a turn older than the last MaxTurns. Codex's turns
// page so while an older turn's items complete inside a later one.
func TestTurnsPageBack(t *testing.T) {
	const total = 2*MaxTurns + 5
	formats := map[string]func(i int) []string{
		ClaudeJSONL: func(i int) []string {
			return []string{
				fmt.Sprintf(`{"type":"user","promptId":"n%d","isSidechain":false,"origin":{"kind":"human"},"timestamp":"2026-12-09T10:%02d:00.000Z","message":{"role":"user","content":"go %d"}}`, i, i, i),
				fmt.Sprintf(`{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:%02d:10.000Z","message":{"model":"claude-opus-5-5","stop_reason":"tool_use","id":"a%d","role":"assistant","content":[{"type":"text","text":"on it %d"}]}}`, i, i, i),
				fmt.Sprintf(`{"type":"assistant","isSidechain":false,"timestamp":"2026-12-09T10:%02d:20.000Z","message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"b%d","role":"assistant","content":[{"type":"text","text":"done %d"}]}}`, i, i, i),
			}
		},
		CodexRollout: func(i int) []string {
			lines := []string{
				fmt.Sprintf(`{"timestamp":"2026-12-09T10:%02d:00.000Z","type":"event_msg","payload":{"type":"task_started","turn_id":"n%d"}}`, i, i),
				fmt.Sprintf(`{"timestamp":"2026-12-09T10:%02d:01.000Z","type":"event_msg","payload":{"type":"item_completed","turn_id":"n%d","item":{"type":"UserMessage","content":[{"type":"text","text":"go %d"}]}}}`, i, i, i),
			}
			if i > 0 { // the turn before's update completes in this one
				lines = append(lines, fmt.Sprintf(`{"timestamp":"2026-12-09T10:%02d:10.000Z","type":"event_msg","payload":{"type":"item_completed","turn_id":"n%d","item":{"type":"AgentMessage","content":[{"type":"Text","text":"on it %d"}],"phase":"commentary"}}}`, i-1, i-1, i-1))
			}
			return append(lines, fmt.Sprintf(`{"timestamp":"2026-12-09T10:%02d:20.000Z","type":"event_msg","payload":{"type":"task_complete","turn_id":"n%d","last_agent_message":"done %d"}}`, i, i, i))
		},
		PiJSONL: func(i int) []string {
			return []string{
				fmt.Sprintf(`{"type":"message","id":"n%d","timestamp":"2026-12-09T10:%02d:00.000Z","message":{"role":"user","content":"go %d"}}`, i, i, i),
				fmt.Sprintf(`{"type":"message","id":"a%d","timestamp":"2026-12-09T10:%02d:10.000Z","message":{"role":"assistant","content":[{"type":"text","text":"on it %d"},{"type":"toolCall","id":"c%d","name":"bash","arguments":{}}],"stopReason":"toolUse"}}`, i, i, i, i),
				fmt.Sprintf(`{"type":"message","id":"r%d","timestamp":"2026-12-09T10:%02d:15.000Z","message":{"role":"toolResult","toolCallId":"c%d","content":[{"type":"text","text":"ok"}]}}`, i, i, i),
				fmt.Sprintf(`{"type":"message","id":"b%d","timestamp":"2026-12-09T10:%02d:20.000Z","message":{"role":"assistant","content":[{"type":"text","text":"done %d"}],"stopReason":"stop"}}`, i, i, i),
			}
		},
	}
	ctx := context.Background()
	for format, turn := range formats {
		var lines []string
		if format == PiJSONL {
			lines = append(lines, piHeader)
		}
		for i := range total {
			lines = append(lines, turn(i)...)
		}
		if format == CodexRollout { // the last turn's update completes after its end
			lines = append(lines, strings.ReplaceAll(turn(total)[2], fmt.Sprintf("10:%02d:10", total-1), fmt.Sprintf("10:%02d:30", total-1)))
		}
		path := write(t, lines...)
		ids := func(turns []Turn) (first, last int) {
			_, _ = fmt.Sscanf(turns[0].ID, "n%d", &first)
			_, _ = fmt.Sscanf(turns[len(turns)-1].ID, "n%d", &last)
			return first, last
		}
		before := ""
		for _, want := range []struct {
			first, last int
			earlier     bool
		}{{total - MaxTurns, total - 1, true}, {total - 2*MaxTurns, total - MaxTurns - 1, true}, {0, total - 2*MaxTurns - 1, false}} {
			got, earlier, err := Turns(ctx, path, format, MaxTurns, before)
			if err != nil || len(got) != want.last-want.first+1 || earlier != want.earlier {
				t.Fatalf("%s before %q: %d turns, earlier %v, %v", format, before, len(got), earlier, err)
			}
			if first, last := ids(got); first != want.first || last != want.last {
				t.Fatalf("%s before %q: n%d to n%d", format, before, first, last)
			}
			for _, tn := range got {
				var i int
				_, _ = fmt.Sscanf(tn.ID, "n%d", &i)
				if tn.Reply != fmt.Sprintf("done %d", i) || len(tn.Updates) != 1 || tn.Updates[0].Text != fmt.Sprintf("on it %d", i) ||
					tn.Since != at(fmt.Sprintf("2026-12-09T10:%02d:00.000Z", i)) || tn.Since.After(tn.Until) {
					t.Errorf("%s: turn %+v", format, tn)
				}
			}
			before = got[0].ID
		}
		if got, earlier, err := Turns(ctx, path, format, MaxTurns, "n0"); err != nil || len(got) != 0 || earlier {
			t.Errorf("%s before the first turn: %+v, earlier %v, %v", format, got, earlier, err)
		}
		if got, earlier, err := Turns(ctx, path, format, 2, "n2"); err != nil || len(got) != 2 || got[0].ID != "n0" || earlier {
			t.Errorf("%s the first two turns: %+v, earlier %v, %v", format, got, earlier, err)
		}
		if _, _, err := Turns(ctx, path, format, MaxTurns, "nope"); !errors.Is(err, ErrNoTurn) {
			t.Errorf("%s before a turn it does not hold: %v", format, err)
		}
		if got, err := Whole(ctx, path, format, "n3"); err != nil || got.ID != "n3" || got.Reply != "done 3" || len(got.Updates) != 1 {
			t.Errorf("%s a turn older than the last %d, whole: %+v, %v", format, MaxTurns, got, err)
		}
		short := write(t, lines[:len(turn(0))*3]...)
		if format == PiJSONL {
			short = write(t, lines[:1+len(turn(0))*3]...)
		}
		if got, earlier, err := Turns(ctx, short, format, 3, ""); err != nil || len(got) != 3 || earlier {
			t.Errorf("%s all its turns: %d, earlier %v, %v", format, len(got), earlier, err)
		}
	}
}

// equal reports whether two turns are the same.
func equal(a, b Turn) bool { return fmt.Sprintf("%+v", a) == fmt.Sprintf("%+v", b) }
