package adapter

import (
	"bytes"
	"encoding/json"
	"io"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"testing/iotest"
)

// agyEvent is a payload as Antigravity CLI 1.5 sends it, with the common
// fields it was seen to send, content included, and those given.
func agyEvent(event string, fields map[string]any) []byte {
	all := map[string]any{
		"artifactDirectoryPath": "/home/me/.gemini/antigravity-cli/brain/c1",
		"conversationId":        "c1",
		"rootConversationId":    "c1",
		"cwd":                   "/work",
		"hookEventName":         event,
		"lastUserInput":         "secret prompt",
		"modelName":             "gemini-4-neon-xhigh",
		"transcriptPath":        "/home/me/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl",
		"workspacePaths":        []any{"/work"},
	}
	for k, v := range fields {
		all[k] = v
	}
	b, _ := json.Marshal(all)
	return b
}

func TestMapAgy(t *testing.T) {
	sub := map[string]any{"conversationId": "s1"}
	with := func(base map[string]any, more map[string]any) map[string]any {
		out := map[string]any{}
		for _, m := range []map[string]any{base, more} {
			for k, v := range m {
				out[k] = v
			}
		}
		return out
	}
	call := map[string]any{"toolCall": map[string]any{"id": "call_1", "name": "run_command", "args": map[string]any{"CommandLine": "rm -rf /"}}, "stepIdx": 2}
	for _, c := range []struct {
		name   string
		event  string
		fields map[string]any
		want   Transition
	}{
		{"start", "SessionStart", nil, Transition{Action: Set, State: Idle, Fresh: true}},
		{"turn", "PreInvocation", map[string]any{"invocationNum": 0, "initialNumSteps": 5}, Transition{Action: Set, State: Working, Turn: "5", KeepSubagents: true}},
		{"model asked again", "PreInvocation", map[string]any{"invocationNum": 1, "initialNumSteps": 7}, Transition{Action: Settle, AgyContinuation: 7}},
		{"tool start", "PreToolUse", call, Transition{Action: Start, Call: Call{Tool: "run_command", ID: "call_1"}}},
		{"tool finish", "PostToolUse", with(call, map[string]any{"error": "exit status 1"}), Transition{Action: Finish, Call: Call{Tool: "run_command", ID: "call_1"}}},
		{"stop", "Stop", map[string]any{"executionNum": 0, "terminationReason": "NO_TOOL_CALL", "error": "", "fullyIdle": false, "continuationActive": false}, Transition{Action: Set, State: Idle}},
		{"stop on error", "Stop", map[string]any{"terminationReason": "ERROR", "error": "quota exhausted"}, Transition{Action: Set, State: Idle, Kind: KindError, Reason: "quota exhausted", KeepSubagents: true}},
		{"subagent start", "SessionStart", sub, Transition{Action: Spawn, Call: Call{Agent: "s1"}}},
		{"subagent turn", "PreInvocation", with(sub, map[string]any{"invocationNum": 0, "initialNumSteps": 0}), Transition{Action: Spawn, Turn: "0", Call: Call{Agent: "s1"}}},
		{"subagent model asked again", "PreInvocation", with(sub, map[string]any{"invocationNum": 1, "initialNumSteps": 3}), Transition{Action: Settle, Call: Call{Agent: "s1"}}},
		{"subagent tool start", "PreToolUse", with(sub, call), Transition{Action: Start, Call: Call{Agent: "s1", Tool: "run_command", ID: "call_1"}}},
		{"subagent stop", "Stop", with(sub, map[string]any{"terminationReason": "NO_TOOL_CALL"}), Transition{Action: Reap, Call: Call{Agent: "s1"}}},
		{"after invocation", "PostInvocation", map[string]any{"invocationNum": 0, "initialNumSteps": 5}, Transition{}},
		{"other events", "Notification", nil, Transition{}},
	} {
		t.Run(c.name, func(t *testing.T) {
			p, err := DecodeAgy(agyEvent(c.event, c.fields))
			if err != nil {
				t.Fatal(err)
			}
			if got := Map("agy", p); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("got %+v, want %+v", got, c.want)
			}
		})
	}
}

// A subagent's events are its root conversation's session, under its own
// conversation as agent_id, without the path of its own transcript;
// content is never kept.
func TestDecodeAgy(t *testing.T) {
	p, err := DecodeAgy(agyEvent("PreToolUse", map[string]any{
		"conversationId": "s1", "rootConversationId": "c1",
		"toolCall": map[string]any{"id": "call_1", "name": "run_command", "args": map[string]any{"CommandLine": "secret"}},
	}))
	want := Payload{
		HookEventName: "PreToolUse", SessionID: "c1", AgentID: "s1", Cwd: "/work",
		ToolName: "run_command", ToolUseID: "call_1",
	}
	if err != nil || !reflect.DeepEqual(p, want) {
		t.Fatalf("got %+v, %v; want %+v", p, err, want)
	}
	if strings.Contains(fmtPayload(p), "secret") {
		t.Error("content kept")
	}
	if p, err := DecodeAgy(agyEvent("Stop", nil)); err != nil || p.SessionID != "c1" || p.AgentID != "" ||
		p.TranscriptPath != "/home/me/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl" {
		t.Errorf("the root conversation's event: %+v, %v", p, err)
	}
	if _, err := DecodeAgy([]byte(`{"hookEventName":"Stop"}`)); err == nil {
		t.Error("a payload without a conversation decoded")
	}
	if _, err := Decode(agyEvent("Stop", nil)); err == nil {
		t.Error("Antigravity CLI's payload passed for the shared vocabulary")
	}
}

func fmtPayload(p Payload) string { b, _ := json.Marshal(p); return string(b) }

// unmarshalAgy decodes an Antigravity CLI payload with encoding/json:
// what DecodeAgyReader must agree with.
func unmarshalAgy(data []byte) (Payload, error) {
	var a agyPayload
	if err := json.Unmarshal(data, &a); err != nil {
		return Payload{}, err
	}
	return a.payload()
}

func agreesAgy(t *testing.T, data []byte) {
	t.Helper()
	want, wantErr := unmarshalAgy(data)
	for name, r := range map[string]io.Reader{
		"whole":     bytes.NewReader(data),
		"bytewise":  iotest.OneByteReader(bytes.NewReader(data)),
		"eof-early": iotest.DataErrReader(bytes.NewReader(data)),
	} {
		got, err := DecodeAgyReader(r, int64(len(data)))
		if (err != nil) != (wantErr != nil) {
			t.Fatalf("%s: DecodeAgyReader(%.200q): %v; encoding/json: %v", name, data, err, wantErr)
		}
		if err == nil && !reflect.DeepEqual(got, want) {
			t.Fatalf("%s: DecodeAgyReader(%.200q) = %+v; encoding/json: %+v", name, data, got, want)
		}
	}
}

// agyPayloads tell decoders apart on what Antigravity CLI's payloads add:
// integers, the tool call's object, and content to pass over.
func agyPayloads() []string {
	inv := func(members ...string) string {
		return `{"hookEventName":"PreInvocation","conversationId":"c1"` + strings.Join(append([]string{""}, members...), ",") + `}`
	}
	out := []string{
		string(agyEvent("SessionStart", nil)),
		string(agyEvent("Stop", map[string]any{"terminationReason": "ERROR", "error": "e", "fullyIdle": true})),
		inv(), inv(`"invocationNum":0`, `"initialNumSteps":38`), inv(`"invocationNum":2`, `"initialNumSteps":38`),
		inv(`"invocationNum":-0`), inv(`"initialNumSteps":-12`), inv(`"initialNumSteps":0`),
		inv(`"initialNumSteps":9223372036854775807`), inv(`"initialNumSteps":9223372036854775808`),
		inv(`"initialNumSteps":-9223372036854775808`), inv(`"initialNumSteps":-9223372036854775809`),
		inv(`"initialNumSteps":123456789012345678901234567890`), inv(`"initialNumSteps":18446744073709551615`),
		inv(`"initialNumSteps":1.5`), inv(`"initialNumSteps":1e2`), inv(`"initialNumSteps":10E0`), inv(`"initialNumSteps":0.0`),
		inv(`"initialNumSteps":01`), inv(`"initialNumSteps":-`), inv(`"initialNumSteps":+1`), inv(`"initialNumSteps":"5"`),
		inv(`"initialNumSteps":true`), inv(`"initialNumSteps":null`), inv(`"initialNumSteps":5`, `"initialNumSteps":null`),
		inv(`"initialNumSteps":[]`), inv(`"initialNumSteps":{}`), inv(`"InitialNumSteps":7`), inv(`"INVOCATIONNUM":1`),
		inv(`"invocationNum":1`, `"invocationNum":0`), inv(`"hookEventName":"PreInvocation"`),
		inv(`"toolCall":{"id":"a","name":"run_command","args":{"CommandLine":"x","n":[1,{"y":null}]}}`),
		inv(`"toolCall":{"id":"a"}`, `"toolCall":{"name":"b"}`), inv(`"toolCall":{"id":"a"}`, `"toolCall":null`),
		inv(`"toolCall":null`), inv(`"toolCall":[]`), inv(`"toolCall":"x"`), inv(`"toolCall":{"id":5}`), inv(`"toolCall":{"ID":"a","Name":"b"}`),
		inv(`"toolCall":{"args":` + strings.Repeat("[", maxDepth-2) + strings.Repeat("]", maxDepth-2) + `}`),
		inv(`"toolCall":{"args":` + strings.Repeat("[", maxDepth-1) + strings.Repeat("]", maxDepth-1) + `}`),
		inv(`"rootConversationId":"c1"`), inv(`"rootConversationId":"r1"`), inv(`"rootConversationId":""`),
		inv(`"conversationId":""`, `"rootConversationId":"r1"`),
		inv(`"rootConversationId":"`+strings.Repeat("r", 2*MaxName)+`"`, `"conversationId":"`+strings.Repeat("r", 2*MaxName)+`x"`),
		inv(`"cwd":"/` + strings.Repeat("d", MaxPath) + `"`), inv(`"transcriptPath":"/` + strings.Repeat("d", MaxPath-1) + `"`),
		inv(`"lastUserInput":"`+strings.Repeat(`é\"x`, 1000)+`"`, `"workspacePaths":["/a","/b"]`),
		inv(`"session_id":"s9"`, `"hook_event_name":"Stop"`),
		`{"conversationId":"c1"}`, `{}`, `[]`, `{"hookEventName":"Stop","conversationId":"c1"} x`, `{"hookEventName":"Stop","conversationId":"c1"`,
	}
	return out
}

func TestDecodeAgyAgreesWithEncodingJSON(t *testing.T) {
	for _, in := range agyPayloads() {
		agreesAgy(t, []byte(in))
	}
}

// Every field agyPayload declares is decoded under the key its tag names.
func TestDecodeAgyReadsEveryField(t *testing.T) {
	fields := []string{`"hookEventName":"PreInvocation"`, `"conversationId":"c1"`}
	for _, f := range reflect.VisibleFields(reflect.TypeFor[agyPayload]()) {
		key := f.Tag.Get("json")
		switch f.Type.Kind() {
		case reflect.String:
			if key != "hookEventName" && key != "conversationId" {
				fields = append(fields, `"`+key+`":"`+f.Name+`"`)
			}
		case reflect.Int:
			fields = append(fields, `"`+key+`":7`)
		case reflect.Struct:
			fields = append(fields, `"`+key+`":{"id":"ID","name":"Name"}`)
		default:
			t.Fatalf("field %s of kind %s", f.Name, f.Type.Kind())
		}
	}
	data := []byte("{" + strings.Join(fields, ",") + "}")
	agreesAgy(t, data)
	a, err := decodeAgy(bytes.NewReader(data), int64(len(data)))
	want := agyPayload{
		HookEventName: "PreInvocation", Conversation: "c1", Root: "Root", Cwd: "Cwd", TranscriptPath: "TranscriptPath",
		TerminationReason: "TerminationReason", Error: "Error", ToolCall: agyCall{ID: "ID", Name: "Name"},
		InvocationNum: 7, InitialNumSteps: 7,
	}
	if err != nil || a != want {
		t.Errorf("fields not decoded: %+v, %v", a, err)
	}
}

func FuzzDecodeAgy(f *testing.F) {
	for _, in := range agyPayloads() {
		f.Add([]byte(in))
	}
	f.Fuzz(agreesAgy)
}

// The prompt and a tool call's arguments are passed over, never held.
func TestDecodeAgyHoldsNoContent(t *testing.T) {
	event := func(size int) []byte {
		text := strings.Repeat(`lorem \"ipsum\" é中😀 é `, size/32+1)
		return []byte(`{"hookEventName":"PreToolUse","conversationId":"c1","lastUserInput":"` + text +
			`","toolCall":{"id":"call_1","name":"run_command","args":{"CommandLine":"` + text + `","n":[1,2]}}}`)
	}
	alloc := func(data []byte) uint64 {
		const runs = 3
		var before, after runtime.MemStats
		runtime.GC()
		runtime.ReadMemStats(&before)
		for range runs {
			if _, err := DecodeAgyReader(bytes.NewReader(data), int64(len(data))); err != nil {
				t.Fatal(err)
			}
		}
		runtime.ReadMemStats(&after)
		return (after.TotalAlloc - before.TotalAlloc) / runs
	}
	if small, large := alloc(event(1<<10)), alloc(event(16<<20)); large > 64<<10 || large > small+4<<10 {
		t.Errorf("a 16 MiB payload allocates %d bytes, a 1 KiB one %d", large, small)
	}
}
