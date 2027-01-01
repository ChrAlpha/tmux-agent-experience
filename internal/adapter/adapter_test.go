package adapter

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"testing/iotest"
	"unicode/utf8"

	"github.com/ChrAlpha/tmux-agent-experience/internal/contextio"
)

func payload(t *testing.T, fields map[string]any) Payload {
	t.Helper()
	if _, ok := fields["session_id"]; !ok {
		fields["session_id"] = "s1"
	}
	b, _ := json.Marshal(fields)
	p, err := Decode(b)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestMap(t *testing.T) {
	cases := []struct {
		name  string
		agent string
		in    map[string]any
		want  Transition
	}{
		{"claude start", "claude", map[string]any{"hook_event_name": "SessionStart", "source": "startup"}, Transition{Action: Set, State: Idle, Fresh: true}},
		{"claude compact keeps state", "claude", map[string]any{"hook_event_name": "SessionStart", "source": "compact"}, Transition{}},
		{"claude prompt", "claude", map[string]any{"hook_event_name": "UserPromptSubmit", "prompt_id": "p1", "prompt": "secret"}, Transition{Action: Set, State: Working, Turn: "p1", KeepSubagents: true}},
		{"claude question", "claude", map[string]any{"hook_event_name": "PreToolUse", "tool_name": "AskUserQuestion", "tool_use_id": "q1", "prompt_id": "p1"}, Transition{Action: Ask, State: Blocked, Kind: KindQuestion, Turn: "p1", Prompt: Prompt{Tool: "AskUserQuestion"}, Call: Call{Tool: "AskUserQuestion", ID: "q1"}}},
		{"claude tool start", "claude", map[string]any{"hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_use_id": "u1", "agent_id": "a1"}, Transition{Action: Start, Call: Call{Agent: "a1", Tool: "Bash", ID: "u1"}}},
		{"claude permission", "claude", map[string]any{"hook_event_name": "PermissionRequest", "tool_name": "Bash"}, Transition{Action: Ask, State: Blocked, Kind: KindPermission, Prompt: Prompt{Tool: "Bash"}}},
		{"claude question via permission flow", "claude", map[string]any{"hook_event_name": "PermissionRequest", "tool_name": "AskUserQuestion"}, Transition{Action: Ask, State: Blocked, Kind: KindQuestion, Prompt: Prompt{Tool: "AskUserQuestion"}}},
		{"claude subagent permission", "claude", map[string]any{"hook_event_name": "PermissionRequest", "agent_id": "a1", "tool_name": "Bash"}, Transition{Action: Ask, State: Blocked, Kind: KindPermission, Prompt: Prompt{Agent: "a1", Tool: "Bash"}}},
		{"claude elicitation", "claude", map[string]any{"hook_event_name": "Elicitation"}, Transition{Action: Ask, State: Blocked, Kind: KindQuestion, Prompt: Prompt{Tool: elicitation}}},
		{"claude elicitation result", "claude", map[string]any{"hook_event_name": "ElicitationResult"}, Transition{Action: Answer, Prompt: Prompt{Tool: elicitation}}},
		{"claude tool finish", "claude", map[string]any{"hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_use_id": "u1", "agent_id": "a1"}, Transition{Action: Finish, Call: Call{Agent: "a1", Tool: "Bash", ID: "u1"}}},
		{"claude failed tool finish", "claude", map[string]any{"hook_event_name": "PostToolUseFailure", "tool_name": "Bash", "tool_use_id": "u2"}, Transition{Action: Finish, Call: Call{Tool: "Bash", ID: "u2"}}},
		{"claude batch", "claude", map[string]any{"hook_event_name": "PostToolBatch", "agent_id": "a1", "tool_calls": []any{map[string]any{"tool_response": "secret"}}}, Transition{Action: Settle, Call: Call{Agent: "a1"}}},
		{"claude subagent start", "claude", map[string]any{"hook_event_name": "SubagentStart", "agent_id": "a1", "agent_type": "Explore"}, Transition{Action: Spawn, Call: Call{Agent: "a1"}}},
		{"claude subagent stop", "claude", map[string]any{"hook_event_name": "SubagentStop", "agent_id": "a1"}, Transition{Action: Reap, Call: Call{Agent: "a1"}}},
		{"claude internal agent stop without id ignored", "claude", map[string]any{"hook_event_name": "SubagentStop"}, Transition{}},
		{"claude idle notification", "claude", map[string]any{"hook_event_name": "Notification", "notification_type": "idle_prompt", "prompt_id": "p1"}, Transition{Action: Set, State: Idle, Turn: "p1", Late: true}},
		{"claude permission notification", "claude", map[string]any{"hook_event_name": "Notification", "notification_type": "permission_prompt"}, Transition{Action: Ask, State: Blocked, Kind: KindPermission, Reminder: true}},
		{"claude other notification", "claude", map[string]any{"hook_event_name": "Notification", "notification_type": "auth_success"}, Transition{}},
		{"claude stop", "claude", map[string]any{"hook_event_name": "Stop", "prompt_id": "p1", "background_tasks": []any{}}, Transition{Action: Set, State: Idle, Turn: "p1", Background: &[]string{}}},
		{"claude stop without task list", "claude", map[string]any{"hook_event_name": "Stop", "prompt_id": "p1"}, Transition{Action: Set, State: Idle, Turn: "p1"}},
		{"claude stop with background", "claude", map[string]any{"hook_event_name": "Stop", "background_tasks": []any{map[string]any{"id": "a7", "type": "subagent", "description": "secret"}}}, Transition{Action: Set, State: Idle, Background: &[]string{"a7"}}},
		{"claude stop failure", "claude", map[string]any{"hook_event_name": "StopFailure"}, Transition{Action: Set, State: Idle, Kind: KindError, KeepSubagents: true}},
		{"claude stop failure names why", "claude", map[string]any{"hook_event_name": "StopFailure", "error": "model_not_found"}, Transition{Action: Set, State: Idle, Kind: KindError, Reason: "model_not_found", KeepSubagents: true}},
		{"claude compacts", "claude", map[string]any{"hook_event_name": "PreCompact", "trigger": "auto", "prompt_id": "p1"}, Transition{Action: Set, State: Working, Kind: KindCompacting, Turn: "p1", KeepSubagents: true}},
		{"claude manual compaction", "claude", map[string]any{"hook_event_name": "PreCompact", "trigger": "manual", "prompt_id": "p1"}, Transition{Action: Set, State: Working, Kind: KindCompacting, Turn: "p1", KeepSubagents: true}},
		{"claude compacted automatically", "claude", map[string]any{"hook_event_name": "PostCompact", "trigger": "auto", "prompt_id": "p1"}, Transition{Action: Set, State: Working, Turn: "p1", KeepSubagents: true}},
		{"claude compacted by hand", "claude", map[string]any{"hook_event_name": "PostCompact", "trigger": "manual", "prompt_id": "p1"}, Transition{Action: Set, State: Idle, Turn: "p1", KeepSubagents: true}},
		{"claude subagent stop ignored", "claude", map[string]any{"hook_event_name": "Stop", "agent_id": "a1"}, Transition{}},
		{"claude end", "claude", map[string]any{"hook_event_name": "SessionEnd", "reason": "other"}, Transition{Action: End}},
		{"codex start", "codex", map[string]any{"hook_event_name": "SessionStart", "source": "startup"}, Transition{Action: Set, State: Idle, Fresh: true}},
		{"codex prompt", "codex", map[string]any{"hook_event_name": "UserPromptSubmit", "turn_id": "t1"}, Transition{Action: Set, State: Working, Turn: "t1", KeepSubagents: true}},
		{"codex subagent prompt ignored", "codex", map[string]any{"hook_event_name": "UserPromptSubmit", "turn_id": "t1", "agent_id": "a"}, Transition{}},
		{"codex permission", "codex", map[string]any{"hook_event_name": "PermissionRequest", "turn_id": "t1", "tool_name": "shell"}, Transition{Action: Ask, State: Blocked, Kind: KindPermission, Turn: "t1", Prompt: Prompt{Tool: "shell"}}},
		{"codex tool start", "codex", map[string]any{"hook_event_name": "PreToolUse", "turn_id": "t1", "tool_name": "Bash", "tool_use_id": "c1"}, Transition{Action: Start, Turn: "t1", Call: Call{Tool: "Bash", ID: "c1"}}},
		{"codex tool finish", "codex", map[string]any{"hook_event_name": "PostToolUse", "turn_id": "t1", "tool_name": "Bash", "tool_use_id": "c1"}, Transition{Action: Finish, Turn: "t1", Call: Call{Tool: "Bash", ID: "c1"}}},
		{"codex model request", "codex", map[string]any{"hook_event_name": "PreModelRequest", "turn_id": "t2", "agent_id": "a"}, Transition{Action: Settle, Turn: "t2", Call: Call{Agent: "a"}}},
		{"codex interrupt", "codex", map[string]any{"hook_event_name": "Interrupt", "turn_id": "t1"}, Transition{Action: Set, State: Idle, Turn: "t1"}},
		{"codex stop", "codex", map[string]any{"hook_event_name": "Stop", "turn_id": "t1"}, Transition{Action: Set, State: Idle, Turn: "t1"}},
		{"codex compacts by hand", "codex", map[string]any{"hook_event_name": "PreCompact", "trigger": "manual", "turn_id": "t2"}, Transition{Action: Set, State: Working, Kind: KindCompacting, Turn: "t2", KeepSubagents: true}},
		{"codex compacted automatically", "codex", map[string]any{"hook_event_name": "PostCompact", "trigger": "auto", "turn_id": "t2"}, Transition{Action: Set, State: Working, Turn: "t2", KeepSubagents: true}},
		{"codex compacted by hand", "codex", map[string]any{"hook_event_name": "PostCompact", "trigger": "manual", "turn_id": "t2"}, Transition{Action: Set, State: Idle, Turn: "t2", KeepSubagents: true}},
		{"codex subagent start", "codex", map[string]any{"hook_event_name": "SubagentStart", "turn_id": "t9", "agent_id": "a", "agent_type": "default"}, Transition{Action: Spawn, Turn: "t9", Call: Call{Agent: "a"}}},
		{"codex subagent stop", "codex", map[string]any{"hook_event_name": "SubagentStop", "turn_id": "t9", "agent_id": "a"}, Transition{Action: Reap, Turn: "t9", Call: Call{Agent: "a"}}},
		{"pi start", "pi", map[string]any{"hook_event_name": "session_start", "source": "startup"}, Transition{Action: Set, State: Idle, Fresh: true}},
		{"pi resume names its last turn", "pi", map[string]any{"hook_event_name": "session_start", "source": "resume", "turn_id": "73544b94"}, Transition{Action: Set, State: Idle, Turn: "73544b94", Fresh: true}},
		{"pi reload keeps state", "pi", map[string]any{"hook_event_name": "session_start", "source": "reload"}, Transition{}},
		{"pi prompt", "pi", map[string]any{"hook_event_name": "message_end", "turn_id": "73544b94"}, Transition{Action: Set, State: Working, Turn: "73544b94", KeepSubagents: true}},
		{"pi run without a prompt", "pi", map[string]any{"hook_event_name": "agent_start"}, Transition{Action: Set, State: Working, KeepSubagents: true}},
		{"pi tool start", "pi", map[string]any{"hook_event_name": "tool_execution_start", "tool_name": "bash", "tool_use_id": "call_1"}, Transition{Action: Start, Call: Call{Tool: "bash", ID: "call_1"}}},
		{"pi tool finish", "pi", map[string]any{"hook_event_name": "tool_execution_end", "tool_name": "bash", "tool_use_id": "call_1"}, Transition{Action: Finish, Call: Call{Tool: "bash", ID: "call_1"}}},
		{"pi dialog", "pi", map[string]any{"hook_event_name": "ui_prompt_start"}, Transition{Action: Ask, State: Blocked, Kind: KindQuestion, Prompt: Prompt{Tool: dialog}}},
		{"pi dialog with request id", "pi", map[string]any{"hook_event_name": "ui_prompt_start", "prompt_id": "abcde1234567"}, Transition{Action: Ask, State: Blocked, Kind: KindQuestion, Prompt: Prompt{Tool: dialog}, Request: "abcde1234567"}},
		{"pi dialog closed", "pi", map[string]any{"hook_event_name": "ui_prompt_end"}, Transition{Action: Answer, Prompt: Prompt{Tool: dialog}}},
		{"pi settled", "pi", map[string]any{"hook_event_name": "agent_settled", "stop_reason": "aborted"}, Transition{Action: Set, State: Idle}},
		{"pi failed turn", "pi", map[string]any{"hook_event_name": "agent_settled", "stop_reason": "error"}, Transition{Action: Set, State: Idle, Kind: KindError}},
		{"pi compacts", "pi", map[string]any{"hook_event_name": "session_before_compact", "trigger": "manual", "turn_id": "t1"}, Transition{Action: Set, State: Working, Kind: KindCompacting, Turn: "t1", KeepSubagents: true}},
		{"pi compacted automatically", "pi", map[string]any{"hook_event_name": "session_compact", "trigger": "auto", "turn_id": "t1"}, Transition{Action: Set, State: Working, Turn: "t1", KeepSubagents: true}},
		{"pi compacted by hand", "pi", map[string]any{"hook_event_name": "session_compact", "trigger": "manual", "turn_id": "t1"}, Transition{Action: Set, State: Idle, Turn: "t1", KeepSubagents: true}},
		{"pi compaction failed", "pi", map[string]any{"hook_event_name": "session_compact_failed", "trigger": "manual", "turn_id": "t1"}, Transition{Action: Set, State: Idle, Turn: "t1", KeepSubagents: true, OnlyCompacting: true}},
		{"pi end", "pi", map[string]any{"hook_event_name": "session_shutdown", "reason": "new"}, Transition{Action: End}},
		{"pi reload goes on", "pi", map[string]any{"hook_event_name": "session_shutdown", "reason": "reload"}, Transition{}},
		{"omp start", "omp", map[string]any{"hook_event_name": "session_start"}, Transition{Action: Set, State: Idle, Fresh: true}},
		{"omp switched to", "omp", map[string]any{"hook_event_name": "session_switch", "source": "resume", "turn_id": "ad08e5b4"}, Transition{Action: Set, State: Idle, Turn: "ad08e5b4", Fresh: true}},
		{"omp prompt", "omp", map[string]any{"hook_event_name": "message_end", "turn_id": "ad08e5b4"}, Transition{Action: Set, State: Working, Turn: "ad08e5b4", KeepSubagents: true}},
		{"omp tool start", "omp", map[string]any{"hook_event_name": "tool_execution_start", "tool_name": "bash", "tool_use_id": "c1"}, Transition{Action: Start, Call: Call{Tool: "bash", ID: "c1"}}},
		{"omp question", "omp", map[string]any{"hook_event_name": "tool_execution_start", "tool_name": "ask", "tool_use_id": "c2"}, Transition{Action: Ask, State: Blocked, Kind: KindQuestion, Prompt: Prompt{Tool: ompAsk}, Call: Call{Tool: ompAsk, ID: "c2"}}},
		{"omp question answered", "omp", map[string]any{"hook_event_name": "tool_execution_end", "tool_name": "ask", "tool_use_id": "c2"}, Transition{Action: Finish, Call: Call{Tool: ompAsk, ID: "c2"}}},
		{"omp approval", "omp", map[string]any{"hook_event_name": "tool_approval_requested", "tool_name": "bash", "tool_use_id": "c3"}, Transition{Action: Ask, State: Blocked, Kind: KindPermission, Prompt: Prompt{Tool: "bash"}, Call: Call{Tool: "bash", ID: "c3"}}},
		{"omp approval decided", "omp", map[string]any{"hook_event_name": "tool_approval_resolved", "tool_name": "bash", "tool_use_id": "c3"}, Transition{Action: Answer, Prompt: Prompt{Tool: "bash"}}},
		{"omp end of turn", "omp", map[string]any{"hook_event_name": "agent_end", "stop_reason": "stop"}, Transition{Action: Set, State: Idle}},
		{"omp failed turn", "omp", map[string]any{"hook_event_name": "agent_end", "stop_reason": "error"}, Transition{Action: Set, State: Idle, Kind: KindError}},
		{"omp end", "omp", map[string]any{"hook_event_name": "session_shutdown", "reason": "quit"}, Transition{Action: End}},
		{"declared start", "gemini", map[string]any{"hook_event_name": "SessionStart", "source": "startup"}, Transition{Action: Set, State: Idle, Fresh: true}},
		{"declared resume names its last turn", "gemini", map[string]any{"hook_event_name": "SessionStart", "source": "resume", "turn_id": "t4"}, Transition{Action: Set, State: Idle, Turn: "t4", Fresh: true}},
		{"declared prompt", "gemini", map[string]any{"hook_event_name": "UserPromptSubmit", "turn_id": "t1", "prompt": "secret"}, Transition{Action: Set, State: Working, Turn: "t1", KeepSubagents: true}},
		{"declared prompt named as claude does", "gemini", map[string]any{"hook_event_name": "UserPromptSubmit", "prompt_id": "p1"}, Transition{Action: Set, State: Working, Turn: "p1", KeepSubagents: true}},
		{"declared tool start", "gemini", map[string]any{"hook_event_name": "PreToolUse", "turn_id": "t1", "tool_name": "AskUserQuestion", "tool_use_id": "c1"}, Transition{Action: Start, Turn: "t1", Call: Call{Tool: "AskUserQuestion", ID: "c1"}}},
		{"declared permission", "gemini", map[string]any{"hook_event_name": "PermissionRequest", "turn_id": "t1", "tool_name": "ExitPlanMode"}, Transition{Action: Ask, State: Blocked, Kind: KindPermission, Turn: "t1", Prompt: Prompt{Tool: "ExitPlanMode", Literal: true}}},
		{"declared permission named as a question", "gemini", map[string]any{"hook_event_name": "PermissionRequest", "turn_id": "t1", "tool_name": "AskUserQuestion"}, Transition{Action: Ask, State: Blocked, Kind: KindPermission, Turn: "t1", Prompt: Prompt{Tool: "AskUserQuestion", Literal: true}}},
		{"declared question", "gemini", map[string]any{"hook_event_name": "Elicitation", "turn_id": "t1"}, Transition{Action: Ask, State: Blocked, Kind: KindQuestion, Turn: "t1", Prompt: Prompt{Tool: elicitation}}},
		{"declared question answered", "gemini", map[string]any{"hook_event_name": "ElicitationResult", "turn_id": "t1"}, Transition{Action: Answer, Turn: "t1", Prompt: Prompt{Tool: elicitation}}},
		{"declared tool finish", "gemini", map[string]any{"hook_event_name": "PostToolUse", "turn_id": "t1", "tool_name": "shell", "tool_use_id": "c1"}, Transition{Action: Finish, Turn: "t1", Call: Call{Tool: "shell", ID: "c1"}}},
		{"declared failed tool finish", "gemini", map[string]any{"hook_event_name": "PostToolUseFailure", "tool_name": "shell", "tool_use_id": "c2"}, Transition{Action: Finish, Call: Call{Tool: "shell", ID: "c2"}}},
		{"declared batch", "gemini", map[string]any{"hook_event_name": "PostToolBatch", "turn_id": "t1"}, Transition{Action: Settle, Turn: "t1"}},
		{"declared model request", "gemini", map[string]any{"hook_event_name": "PreModelRequest", "turn_id": "t1", "agent_id": "a"}, Transition{Action: Settle, Turn: "t1", Call: Call{Agent: "a"}}},
		{"declared subagent start", "gemini", map[string]any{"hook_event_name": "SubagentStart", "agent_id": "a"}, Transition{Action: Spawn, Call: Call{Agent: "a"}}},
		{"declared subagent stop", "gemini", map[string]any{"hook_event_name": "SubagentStop", "agent_id": "a"}, Transition{Action: Reap, Call: Call{Agent: "a"}}},
		{"declared subagent prompt ignored", "gemini", map[string]any{"hook_event_name": "UserPromptSubmit", "turn_id": "t1", "agent_id": "a"}, Transition{}},
		{"declared subagent failure ignored", "gemini", map[string]any{"hook_event_name": "StopFailure", "turn_id": "child", "agent_id": "a", "error": "rate_limit"}, Transition{}},
		{"declared subagent compaction ignored", "gemini", map[string]any{"hook_event_name": "PreCompact", "trigger": "auto", "agent_id": "a"}, Transition{}},
		{"declared subagent compacted ignored", "gemini", map[string]any{"hook_event_name": "PostCompact", "trigger": "manual", "agent_id": "a"}, Transition{}},
		{"declared stop", "gemini", map[string]any{"hook_event_name": "Stop", "turn_id": "t1", "background_tasks": []any{map[string]any{"id": "a7"}}}, Transition{Action: Set, State: Idle, Turn: "t1"}},
		{"declared interrupt", "gemini", map[string]any{"hook_event_name": "Interrupt", "turn_id": "t1"}, Transition{Action: Set, State: Idle, Turn: "t1"}},
		{"declared stop failure", "gemini", map[string]any{"hook_event_name": "StopFailure", "turn_id": "t1", "error": "rate_limit"}, Transition{Action: Set, State: Idle, Kind: KindError, Turn: "t1", Reason: "rate_limit", KeepSubagents: true}},
		{"declared compacts", "gemini", map[string]any{"hook_event_name": "PreCompact", "trigger": "auto", "turn_id": "t1"}, Transition{Action: Set, State: Working, Kind: KindCompacting, Turn: "t1", KeepSubagents: true}},
		{"declared compacted by hand", "gemini", map[string]any{"hook_event_name": "PostCompact", "trigger": "manual", "turn_id": "t1"}, Transition{Action: Set, State: Idle, Turn: "t1", KeepSubagents: true}},
		{"declared end", "gemini", map[string]any{"hook_event_name": "SessionEnd"}, Transition{Action: End}},
		{"declared notification ignored", "gemini", map[string]any{"hook_event_name": "Notification", "notification_type": "idle_prompt"}, Transition{}},
		{"declared names its own events otherwise", "gemini", map[string]any{"hook_event_name": "AfterAgent"}, Transition{}},
		{"undeclarable agent", "bash", map[string]any{"hook_event_name": "Stop"}, Transition{}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := Map(c.agent, payload(t, c.in)); !reflect.DeepEqual(got, c.want) {
				t.Fatalf("got %+v, want %+v", got, c.want)
			}
		})
	}
}

func TestDecodeDropsContent(t *testing.T) {
	p := payload(t, map[string]any{
		"hook_event_name": "UserPromptSubmit", "prompt": "do not keep me",
		"last_assistant_message": "nor me", "tool_input": map[string]any{"command": "rm -rf /"},
		"background_tasks": []any{map[string]any{"id": "a7", "description": "or this"}},
	})
	b, _ := json.Marshal(p)
	for _, secret := range []string{"do not keep me", "nor me", "rm -rf", "or this"} {
		if strings.Contains(string(b), secret) {
			t.Fatalf("decoded payload retains %q: %s", secret, b)
		}
	}
}

// A payload's permission_mode keeps its class and nothing else: the raw mode
// never reaches a record, and an unknown one is dropped.
func TestDecodeKeepsPermissionClass(t *testing.T) {
	for mode, want := range map[string]string{
		"bypassPermissions": PermissionBypass,
		"default":           PermissionPrompting,
		"acceptEdits":       PermissionPrompting,
		"auto":              PermissionPrompting,
		"plan":              PermissionPrompting,
		"dontAsk":           PermissionPrompting,
		"":                  "",
		"allow":             "",
		"bypass\n":          "",
	} {
		p := payload(t, map[string]any{"hook_event_name": "PreToolUse", "permission_mode": mode})
		if p.PermissionClass() != want {
			t.Errorf("permission_mode %q is class %q, want %q", mode, p.PermissionClass(), want)
		}
		if want == "" && p.PermissionMode != "" {
			t.Errorf("permission_mode %q kept %q", mode, p.PermissionMode)
		}
	}
}

func TestDecodeRejectsIncomplete(t *testing.T) {
	for _, in := range []string{`{}`, `{"session_id":"x"}`, `{"hook_event_name":"Stop"}`, `not json`} {
		if _, err := Decode([]byte(in)); err == nil {
			t.Errorf("Decode(%s) succeeded", in)
		}
	}
}

// What a payload keeps is bounded whatever an agent sends: a path longer
// than any path is dropped, names and ids are cut at a character boundary
// the same way every time, and a Stop lists a bounded number of tasks.
func TestDecodeBoundsWhatItKeeps(t *testing.T) {
	long := strings.Repeat("é", MaxName) // two bytes each
	tasks := make([]string, 0, 3*MaxTasks)
	for range 3 * MaxTasks {
		tasks = append(tasks, `{"id":"`+long+`"}`)
	}
	payload := `{"hook_event_name":"Stop","session_id":"s1","cwd":"/` + strings.Repeat("d", MaxPath) + `",` +
		`"transcript_path":"/t.jsonl","inbox":"/` + strings.Repeat("i", MaxPath) + `",` +
		`"tool_name":"` + long + `","prompt_id":"` + long + `","kind":"` + long + `",` +
		`"reason":"` + long + `","stop_reason":"` + long + `","mode":"` + long + `","error":"` + long + `","trigger":"` + long + `",` +
		`"background_tasks":[` + strings.Join(tasks, ",") + `]}`
	p, err := Decode([]byte(payload))
	if err != nil {
		t.Fatal(err)
	}
	if p.Cwd != "" || p.TranscriptPath != "/t.jsonl" || p.Inbox != "" {
		t.Errorf("cwd %d bytes, transcript %q, inbox %d bytes", len(p.Cwd), p.TranscriptPath, len(p.Inbox))
	}
	inboxed, err := Decode([]byte(`{"hook_event_name":"Stop","session_id":"s1","inbox":"/tmp/pi.sock"}`))
	if err != nil || inboxed.Inbox != "/tmp/pi.sock" {
		t.Errorf("inbox %q: %v", inboxed.Inbox, err)
	}
	for _, f := range []string{p.ToolName, p.PromptID, p.Reason, p.StopReason, p.Mode, p.Error, p.Trigger, p.RequestKind, (*p.BackgroundTasks)[0].ID} {
		if len(f) > MaxName || !utf8.ValidString(f) || !strings.HasPrefix(long, f) {
			t.Errorf("a name was not cut cleanly: %d bytes", len(f))
		}
	}
	if len(*p.BackgroundTasks) != MaxTasks {
		t.Errorf("%d background tasks kept", len(*p.BackgroundTasks))
	}
	again, _ := Decode([]byte(payload))
	if again.ToolName != p.ToolName {
		t.Error("the same name is cut differently")
	}
}

// unmarshal decodes a payload with encoding/json's Unmarshal, as Decode once
// did, and bounds it as DecodeReader does: what DecodeReader must agree with.
func unmarshal(data []byte) (Payload, error) {
	var p Payload
	if err := json.Unmarshal(data, &p); err != nil {
		return p, err
	}
	if p.SessionID == "" || p.HookEventName == "" {
		return p, errors.New("hook payload lacks session_id or hook_event_name")
	}
	p.bound()
	return p, nil
}

// agrees checks that DecodeReader decodes data as encoding/json does,
// however the reader splits it: it fails where Unmarshal fails, and keeps
// what Unmarshal would have kept.
func agrees(t *testing.T, data []byte) {
	t.Helper()
	want, wantErr := unmarshal(data)
	for name, r := range map[string]io.Reader{
		"whole":     bytes.NewReader(data),
		"bytewise":  iotest.OneByteReader(bytes.NewReader(data)),
		"eof-early": iotest.DataErrReader(bytes.NewReader(data)),
	} {
		got, err := DecodeReader(r, int64(len(data)))
		if (err != nil) != (wantErr != nil) {
			t.Fatalf("%s: DecodeReader(%.200q): %v; encoding/json: %v", name, data, err, wantErr)
		}
		if err == nil && !reflect.DeepEqual(got, want) {
			t.Fatalf("%s: DecodeReader(%.200q) = %+v; encoding/json: %+v", name, data, got, want)
		}
	}
}

// payloads are inputs that tell decoders apart: JSON's grammar and its
// limits, encoding/json's decoding of strings, keys, null, duplicates and
// mismatched types, and the bounds on what a payload keeps.
func payloads() []string {
	stop := func(members ...string) string {
		return `{"hook_event_name":"Stop","session_id":"s1"` + strings.Join(append([]string{""}, members...), ",") + `}`
	}
	nested := func(n int) string { return strings.Repeat("[", n) + strings.Repeat("]", n) }
	tasks := func(n int, task func(i int) string) string {
		list := make([]string, n)
		for i := range list {
			list[i] = task(i)
		}
		return `"background_tasks":[` + strings.Join(list, ",") + `]`
	}
	withID := func(i int) string { return `{"id":"t` + strings.Repeat("x", i) + `"}` }
	bare := func(int) string { return `{}` }
	return []string{
		// Grammar.
		stop(),
		" \t\r\n" + stop() + " \t\r\n",
		`{ "hook_event_name" : "Stop" , "session_id" : "s1" }`,
		stop(`"tool_input":{"command":"rm -rf /","nested":[1,-2.5e+3,0,-0,1E9,0.5E-1,true,false,null,{},[],{"a":[{"b":"\"}"}]}]}`),
		stop(`"tool_response":[[],[[]],{"":{}}]`, `"":1`),
		stop(`"x":0`, `"x":-0`, `"x":-0.0e0`, `"x":123456789012345678901234567890`, `"x":true`, `"x":false`, `"x":null`),
		stop(`"x":` + nested(maxDepth-1)),
		stop(`"x":` + nested(maxDepth)),
		stop(`"x":{"a":{"b":[{"c":[]}]}}`),
		stop(`"background_tasks":[{"x":` + nested(maxDepth-3) + `}]`),
		stop(`"background_tasks":[{"x":` + nested(maxDepth-2) + `}]`),
		"", " ", "{", "}", "[]", `"x"`, "null", "1", "true", "[" + stop() + "]",
		`{"hook_event_name":"Stop","session_id":"s1"`,
		`{"hook_event_name":"Stop","session_id":"s1`,
		stop() + "x", stop() + "{}", stop() + ",", stop() + "\x00", stop() + " 1", stop() + stop(),
		"\xef\xbb\xbf" + stop(),
		`{,}`, `{"a"}`, `{"a":}`, `{"a" 1}`, stop(`"a":1 "b":2`), stop(`"a":1,`), stop(`"a":[1,]`), stop(`"a":[,1]`),
		stop(`"a":{"b":1,}`), stop(`"a":[}`), stop(`"a":{]`), stop(`"a":{"b"}`), stop(`"a":{1:2}`),
		stop(`"x":tru`), stop(`"x":nul`), stop(`"x":True`), stop(`"x":nulll`), stop(`"x":fals`), stop(`"cwd":nul`),
		stop(`"x":01`), stop(`"x":-01`), stop(`"x":-`), stop(`"x":1.`), stop(`"x":.5`), stop(`"x":+1`), stop(`"x":1e`),
		stop(`"x":1e+`), stop(`"x":0x1`), stop(`"x":--1`), stop(`"x":1.e3`), stop(`"x":NaN`), stop(`"x":-Infinity`),
		// Strings.
		stop(`"last_assistant_message":"he said \"hi\" \\ \/ \b\f\n\r\t \u0041\u00e9\ud83d\ude00 é中😀` + "\xff\""),
		stop(`"cwd":"/a\"b\\c\/d\b\f\n\r\te"`),
		stop(`"tool_name":"\u00e9\u4E2D\ud83d\ude00\uDBFF\uDFFF\u0000"`),
		stop(`"tool_name":"a\ud83db"`), stop(`"tool_name":"\ud83d\u0041"`), stop(`"tool_name":"\ude00\ud83d"`),
		stop(`"tool_name":"\ud83d\ud83d\ude00"`), stop(`"tool_name":"\ud83d"`), stop(`"tool_name":"\ud83d\n"`),
		stop(`"tool_name":"\ud83d\u12"`), stop(`"tool_name":"\ud83d\uZZZZ"`), stop(`"x":"\ud83d\u0041"`),
		stop("\"tool_name\":\"a\xffb\xe2\x82\xc0\xaf\xed\xa0\x80\xef\xbf\xbd\x7f\xf4\x90\x80\x80\""),
		stop("\"tool_name\":\"\xe2\x82\""), stop("\"tool_name\":\"\xf0\x9f\x98\""),
		stop("\"x\":\"a\x01b\""), stop("\"cwd\":\"a\tb\""), stop(`"x":"\x"`), stop(`"x":"\'"`), stop(`"cwd":"\'"`),
		stop(`"x":"\u12"`), stop(`"x":"\u12g4"`), stop(`"cwd":"\u12"`), stop(`"x":"\`),
		// Keys, null and duplicates.
		stop(`"cwd":null`), stop(`"cwd":"/a","cwd":null`), stop(`"cwd":null,"cwd":"/b"`),
		stop(`"tool_name":"a","tool_name":"b"`), stop(`"session_id":"s2"`), stop(`"session_id":""`),
		stop(`"Tool_Name":"x"`), stop(`"TOOL_NAME":"x","tool_name":"y"`), stop(`"tool_name":"y","TOOL_NAME":"x"`),
		`{"hook_event_name":"Stop","ſession_id":"s1"}`,
		stop(`"session\u005fid":"s2"`), stop(`"\u0073ession_id":"s3"`), stop("\"session_id\xff\":\"s9\""),
		stop(`"tool_name ":"x"`), stop(`"tool-name":"x"`), stop(`"toolname":"x"`),
		`{"session_id":"s1"}`, `{"hook_event_name":"Stop"}`, `{"hook_event_name":"","session_id":"s1"}`, `{}`,
		`{"hook_event_name":"Stop","session_id":null}`,
		// Mismatched types.
		stop(`"cwd":1`), stop(`"cwd":true`), stop(`"cwd":{}`), stop(`"cwd":[]`), stop(`"cwd":"/a","cwd":5`),
		`{"hook_event_name":"Stop","session_id":1}`,
		stop(`"background_tasks":{}`), stop(`"background_tasks":"x"`), stop(`"background_tasks":1`), stop(`"background_tasks":true`),
		stop(`"background_tasks":[1]`), stop(`"background_tasks":["a"]`), stop(`"background_tasks":[{"id":1}]`),
		stop(`"background_tasks":[[]]`), stop(`"background_tasks":[{"id":{}}]`), stop(`"background_tasks":[{},]`),
		stop(`"background_tasks":[,]`), stop(`"background_tasks":[{} {}]`),
		stop(tasks(MaxTasks, bare), `"background_tasks":[`+strings.Repeat(`{},`, MaxTasks)+`{"id":1}]`),
		// Background tasks.
		stop(`"background_tasks":[]`),
		stop(`"background_tasks":[{"id":"a"},{"id":"b","type":"subagent","description":"x"}]`),
		stop(`"background_tasks":[null,{"id":null},{"ID":"c"},{"id":"d","id":"e"},{"İd":"f"}]`),
		stop(`"background_tasks":null`), stop(`"BACKGROUND_TASKS":[{"id":"a"}]`), stop(`"bac\u212aground_tasks":[{"id":"k"}]`),
		stop(`"background_tasks":[{"id":"a"}]`, `"background_tasks":null`),
		stop(`"background_tasks":[{"id":"a"},{"id":"b"}]`, `"background_tasks":[{}]`),
		stop(`"background_tasks":[{"id":"a"},{"id":"b"}]`, `"background_tasks":[{}]`, `"background_tasks":[{},{}]`),
		stop(`"background_tasks":[{"id":"a"},{"id":"b"}]`, `"background_tasks":[]`, `"background_tasks":[{},{}]`),
		stop(`"background_tasks":[{"id":"a"}]`, `"background_tasks":null`, `"background_tasks":[{}]`),
		stop(tasks(3*MaxTasks, withID)),
		stop(tasks(MaxTasks+30, withID), tasks(MaxTasks+10, bare)),
		stop(tasks(MaxTasks+30, withID), tasks(10, bare), tasks(20, bare)),
		// Bounds.
		stop(`"cwd":"/` + strings.Repeat("d", MaxPath-1) + `"`),
		stop(`"cwd":"/` + strings.Repeat("d", MaxPath) + `"`),
		stop(`"cwd":"/` + strings.Repeat("d", 5*MaxPath) + `"`),
		stop(`"cwd":"` + strings.Repeat(`\u00e9`, MaxPath/2) + `"`),
		stop(`"cwd":"` + strings.Repeat(`\u00e9`, MaxPath/2) + `a"`),
		stop(`"cwd":"`+strings.Repeat("a", MaxPath)+`é"`, `"inbox":"`+strings.Repeat("a", MaxPath-1)+`é"`),
		stop(`"tool_name":"`+strings.Repeat("é", 300)+`"`, `"prompt_id":"`+strings.Repeat(`\u00e9`, 300)+`"`,
			`"error":"`+strings.Repeat("\xff", 300)+`"`, `"reason":"`+strings.Repeat("a", MaxName-1)+`é"`,
			`"mode":"`+strings.Repeat(`\ud83d\ude00`, maxHeld/4+1)+`"`, `"source":"`+strings.Repeat("a", maxHeld-1)+`😀"`),
		stop(`"permission_mode":"plan"`), stop(`"permission_mode":"Plan"`), stop(`"permission_mode":"bypassPermissions"`),
		stop(`"permission_mode":"` + strings.Repeat("x", 5*MaxPath) + `"`), stop(`"permission_mode":"plan\u0000"`),
		stop(`"`+strings.Repeat("k", 2*maxHeld)+`":"v"`, `"session_id":"s2"`),
	}
}

// DecodeReader decodes payloads as encoding/json does, keeping what it would
// have kept and refusing what it would have refused.
func TestDecodeAgreesWithEncodingJSON(t *testing.T) {
	for _, in := range payloads() {
		agrees(t, []byte(in))
	}
}

// Every field Payload declares is decoded under the key its tag names.
func TestDecodeReadsEveryField(t *testing.T) {
	fields := []string{`"hook_event_name":"Stop"`, `"session_id":"s1"`}
	for _, f := range reflect.VisibleFields(reflect.TypeFor[Payload]()) {
		key := f.Tag.Get("json")
		if key == "-" {
			continue
		}
		switch f.Type.Kind() {
		case reflect.String:
			fields = append(fields, `"`+key+`":"`+f.Name+`"`)
		case reflect.Pointer:
			fields = append(fields, `"`+key+`":[{"id":"`+f.Name+`"}]`)
		default:
			t.Fatalf("field %s of kind %s", f.Name, f.Type.Kind())
		}
	}
	data := []byte("{" + strings.Join(fields, ",") + "}")
	agrees(t, data)
	p, _ := Decode(data)
	if p.Cwd != "Cwd" || p.Inbox != "Inbox" || p.Error != "Error" || (*p.BackgroundTasks)[0].ID != "BackgroundTasks" {
		t.Errorf("fields not decoded: %+v", p)
	}
}

func FuzzDecode(f *testing.F) {
	for _, in := range payloads() {
		f.Add([]byte(in))
	}
	f.Fuzz(agrees)
}

// stopPayload is a Stop whose last assistant message and tool response run
// to about size bytes, with escapes and characters of every width.
func stopPayload(size int) []byte {
	chunk := `lorem ipsum \"quoted\" \\ \/ \n\t é中😀 \u00e9\ud83d\ude00 `
	text := strings.Repeat(chunk, size/2/len(chunk)+1)
	return []byte(`{"hook_event_name":"Stop","session_id":"s1","prompt_id":"p1","cwd":"/work",` +
		`"last_assistant_message":"` + text + `",` +
		`"tool_response":{"stdout":"` + text + `","exit":0,"lines":[{"n":1,"ok":true,"s":null}]},` +
		`"background_tasks":[{"id":"a7","description":"` + chunk + `"}]}`)
}

// allocated is how many bytes decoding data allocates.
func allocated(t *testing.T, data []byte) uint64 {
	t.Helper()
	const runs = 3
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	for range runs {
		if _, err := DecodeReader(bytes.NewReader(data), int64(len(data))); err != nil {
			t.Fatal(err)
		}
	}
	runtime.ReadMemStats(&after)
	return (after.TotalAlloc - before.TotalAlloc) / runs
}

// Content is passed over, never held: decoding a Stop whose message and
// tool response run to megabytes allocates what decoding a small one does,
// and a field the payload keeps holds only as much as its bound looks at,
// however long it is.
func TestDecodeReaderHoldsNoContent(t *testing.T) {
	small, large := allocated(t, stopPayload(1<<10)), allocated(t, stopPayload(16<<20))
	if large > 64<<10 || large > small+4<<10 {
		t.Errorf("a 16 MiB payload allocates %d bytes, a 1 KiB one %d", large, small)
	}
	fields := []byte(`{"hook_event_name":"Stop","session_id":"s1","cwd":"/` + strings.Repeat("d", 8<<20) + `",` +
		`"error":"` + strings.Repeat("é", 4<<20) + `"}`)
	if long := allocated(t, fields); long > small+16<<10 {
		t.Errorf("16 MiB of kept fields allocate %d bytes", long)
	}
}

// DecodeReader reads at most maxBytes, as contextio.ReadAtMost did: a
// payload any longer fails, whitespace after its object included, and so
// does a reader's failure.
func TestDecodeReaderBoundsItsInput(t *testing.T) {
	payload := `{"hook_event_name":"Stop","session_id":"s1","last_assistant_message":"` + strings.Repeat("x", 100<<10) + `"}`
	n := int64(len(payload))
	for _, c := range []struct {
		in    string
		limit int64
		err   string
	}{
		{payload, n, ""},
		{payload, n + 1, ""},
		{payload, n - 1, "input exceeds"},
		{payload + "\n", n, "input exceeds"},
		{payload, 0, "input exceeds"},
	} {
		p, err := DecodeReader(strings.NewReader(c.in), c.limit)
		if c.err == "" && (err != nil || p.SessionID != "s1") || c.err != "" && (err == nil || !strings.Contains(err.Error(), c.err)) {
			t.Errorf("%d bytes within %d: %v, want %q", len(c.in), c.limit, err, c.err)
		}
	}
	broken := errors.New("broken pipe")
	r := io.MultiReader(strings.NewReader(payload[:n/2]), iotest.ErrReader(broken))
	if _, err := DecodeReader(r, n); !errors.Is(err, broken) {
		t.Errorf("a failed read: %v", err)
	}
}

func BenchmarkDecode(b *testing.B) {
	for _, c := range []struct {
		name string
		data []byte
	}{
		{"PreToolUse", []byte(`{"hook_event_name":"PreToolUse","session_id":"0b6f1c9e-2d4b-4c1e-9a52-8e1d3f7a6b20","prompt_id":"p1",` +
			`"cwd":"/home/u/project","transcript_path":"/home/u/.claude/projects/p/0b6f.jsonl","permission_mode":"default",` +
			`"tool_name":"Bash","tool_use_id":"toolu_01","tool_input":{"command":"go test ./...","description":"` + strings.Repeat("run the tests ", 64) + `"}}`)},
		{"Stop-8MiB", stopPayload(8 << 20)},
	} {
		b.Run(c.name+"/stream", func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(int64(len(c.data)))
			for b.Loop() {
				if _, err := DecodeReader(bytes.NewReader(c.data), 64<<20); err != nil {
					b.Fatal(err)
				}
			}
		})
		// What the hook did before: read the whole payload, then unmarshal it.
		b.Run(c.name+"/unmarshal", func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(int64(len(c.data)))
			for b.Loop() {
				data, err := contextio.ReadAtMost(bytes.NewReader(c.data), 64<<20)
				if err != nil {
					b.Fatal(err)
				}
				if _, err := unmarshal(data); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
