package transcript

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// reply is what read --last uses of the last turn: its id and its reply.
type reply struct{ turn, text string }

func last(t *testing.T, format string, lines ...string) reply {
	t.Helper()
	got, err := Last(context.Background(), write(t, lines...), format)
	if err != nil {
		t.Fatal(err)
	}
	return reply{got.ID, got.Reply}
}

func write(t *testing.T, lines ...string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "t.jsonl")
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// Lines shaped as Claude Code 2.1.317 writes them: one line per content
// block, every user entry naming its prompt, a prompt's with its origin.
const (
	claudePrompt1 = `{"type":"user","promptId":"p1","isSidechain":false,"origin":{"kind":"human"},"message":{"role":"user","content":"first"}}`
	claudeReply1  = `{"type":"assistant","isSidechain":false,"message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"one"}]}}`
	claudePrompt2 = `{"type":"user","promptId":"p2","isSidechain":false,"origin":{"kind":"human"},"message":{"role":"user","content":[{"type":"text","text":"second"}]}}`
	claudeThink   = `{"type":"assistant","isSidechain":false,"message":{"id":"m2","role":"assistant","content":[{"type":"thinking","thinking":"hm"}]}}`
	claudeLook    = `{"type":"assistant","isSidechain":false,"message":{"id":"m2","role":"assistant","content":[{"type":"text","text":"Let me look."}]}}`
	claudeTool    = `{"type":"assistant","isSidechain":false,"message":{"id":"m2","role":"assistant","content":[{"type":"tool_use","id":"u1","name":"Bash","input":{}}]}}`
	claudeResult  = `{"type":"user","promptId":"p2","isSidechain":false,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"u1","content":"ok"}]}}`
	claudeFinalA  = `{"type":"assistant","isSidechain":false,"message":{"id":"m3","role":"assistant","content":[{"type":"text","text":"Found it."}]}}`
	claudeFinalB  = `{"type":"assistant","isSidechain":false,"message":{"id":"m3","role":"assistant","content":[{"type":"text","text":"It is fine."}]}}`
	// Claude Code 2.1.319 projects a peer message as a meta user entry whose
	// origin is the peer; its promptId names the turn it starts.
	claudePeer     = `{"type":"user","uuid":"d648efb3-5e36-4ea6-8d28-3e4d97a8d909","promptId":"p10","isMeta":true,"origin":{"kind":"peer","from":"unknown","verifiedPeerPid":143638,"verifiedPeerProcStart":"61060964"},"promptSource":"system","turnOrigin":"peer"}`
	claudePeerBack = `{"type":"assistant","isSidechain":false,"message":{"id":"m4","role":"assistant","content":[{"type":"text","text":"peer answer"}]}}`
	claudeSide     = `{"type":"assistant","isSidechain":true,"message":{"id":"s1","role":"assistant","content":[{"type":"text","text":"subagent"}]}}`
	claudeMeta     = `{"type":"user","promptId":"p9","isMeta":true,"origin":{"kind":"system"},"message":{"role":"user","content":"caveat"}}`
	claudeOther    = `{"type":"system","subtype":"turn_duration"}`
)

func TestClaudeLast(t *testing.T) {
	ctx := context.Background()
	for _, c := range []struct {
		name  string
		lines []string
		want  reply
	}{
		{"a plain turn", []string{claudePrompt1, claudeReply1, claudeOther}, reply{"p1", "one"}},
		{"the final message after tools, whole",
			[]string{claudePrompt1, claudeReply1, claudePrompt2, claudeThink, claudeLook, claudeTool, claudeResult, claudeFinalA, claudeFinalB, claudeOther},
			reply{"p2", "Found it.\n\nIt is fine."}},
		{"not a subagent's or another meta entry",
			[]string{claudePrompt1, claudeReply1, claudeSide, claudeMeta, claudeOther}, reply{"p1", "one"}},
		{"a peer's message starts its turn",
			[]string{claudePrompt1, claudeReply1, claudePeer, claudePeerBack, claudeOther}, reply{"p10", "peer answer"}},
		{"a turn with no text yet", []string{claudePrompt1, claudeReply1, claudePrompt2, claudeTool}, reply{"p2", ""}},
	} {
		if got := last(t, ClaudeJSONL, c.lines...); got != c.want {
			t.Errorf("%s: %+v; want %+v", c.name, got, c.want)
		}
	}
	if _, err := Last(ctx, write(t, claudeOther), ClaudeJSONL); !errors.Is(err, ErrNoTurn) {
		t.Errorf("no turn: %v", err)
	}
}

// Lines shaped as Codex 0.166 writes its rollout.
const (
	codexMeta     = `{"timestamp":"t","type":"session_meta","payload":{"id":"th"}}`
	codexStarted1 = `{"timestamp":"t","type":"event_msg","payload":{"type":"task_started","turn_id":"t1"}}`
	codexMessage  = `{"timestamp":"t","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"draft"}]}}`
	codexDone1    = `{"timestamp":"t","type":"event_msg","payload":{"type":"task_complete","turn_id":"t1","last_agent_message":"all done"}}`
	codexStarted2 = `{"timestamp":"t","type":"event_msg","payload":{"type":"task_started","turn_id":"t2"}}`
	codexDone2    = `{"timestamp":"t","type":"event_msg","payload":{"type":"task_complete","turn_id":"t2","last_agent_message":null}}`
	codexQuoted   = `{"timestamp":"t","type":"response_item","payload":{"type":"function_call_output","output":"\"task_complete\""}}`
)

func TestCodexLast(t *testing.T) {
	ctx := context.Background()
	for _, c := range []struct {
		name  string
		lines []string
		want  reply
	}{
		{"the turn's last message", []string{codexMeta, codexStarted1, codexMessage, codexDone1}, reply{"t1", "all done"}},
		{"a turn without one", []string{codexMeta, codexStarted1, codexDone1, codexStarted2, codexDone2}, reply{"t2", ""}},
		{"a running turn, which has no reply yet", []string{codexMeta, codexStarted1, codexDone1, codexStarted2, codexMessage, codexQuoted}, reply{"t2", ""}},
	} {
		if got := last(t, CodexRollout, c.lines...); got != c.want {
			t.Errorf("%s: %+v; want %+v", c.name, got, c.want)
		}
	}
	if _, err := Last(ctx, write(t, codexMeta, codexDone1), CodexRollout); !errors.Is(err, ErrNoTurn) {
		t.Errorf("no turn: %v", err)
	}
}

// Lines shaped as Pi 1.5.0 writes its session file: a header, then one
// entry per line with each message whole, user entries naming the turn.
const (
	piHeader  = `{"type":"session","version":3,"id":"01a1c47e-1703-7674-8d3d-120ac80b3d6f","timestamp":"2026-11-10T08:06:00.196Z","cwd":"/w"}`
	piModel   = `{"type":"model_change","id":"efec07c6","parentId":null,"timestamp":"2026-11-10T08:06:00.200Z","provider":"fake","modelId":"echo"}`
	piSystem  = `{"type":"message","id":"808781ee","parentId":"efec07c6","timestamp":"2026-11-10T08:06:24.190Z","message":{"role":"system","content":"","sections":{"preamble":"You are"},"timestamp":1794297984190}}`
	piPrompt1 = `{"type":"message","id":"73544b94","parentId":"808781ee","timestamp":"2026-11-10T08:06:24.190Z","message":{"role":"user","content":[{"type":"text","text":"first"}],"timestamp":1794297984190}}`
	piReply1  = `{"type":"message","id":"b77c7a19","parentId":"73544b94","timestamp":"2026-11-10T08:06:24.195Z","message":{"role":"assistant","content":[{"type":"text","text":"one"}],"stopReason":"stop","timestamp":1794297984195}}`
	piPrompt2 = `{"type":"message","id":"8525eceb","parentId":"b77c7a19","timestamp":"2026-11-10T08:07:05.271Z","message":{"role":"user","content":"second","timestamp":1794298025271}}`
	piCall    = `{"type":"message","id":"531fd8f6","parentId":"8525eceb","timestamp":"2026-11-10T08:07:05.300Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hm"},{"type":"text","text":"Let me look."},{"type":"toolCall","id":"call_1","name":"bash","arguments":{"command":"ls"}}],"stopReason":"toolUse","timestamp":1794298025300}}`
	piResult  = `{"type":"message","id":"c3d4e5f6","parentId":"531fd8f6","timestamp":"2026-11-10T08:07:05.400Z","message":{"role":"toolResult","toolCallId":"call_1","toolName":"bash","content":[{"type":"text","text":"ok"}],"isError":false,"timestamp":1794298025400}}`
	piFinal   = `{"type":"message","id":"d4e5f6a7","parentId":"c3d4e5f6","timestamp":"2026-11-10T08:07:06.000Z","message":{"role":"assistant","content":[{"type":"text","text":"Found it."},{"type":"text","text":"It is fine."}],"stopReason":"stop","timestamp":1794298026000}}`
	piCustom  = `{"type":"custom","id":"e5f6a7b8","parentId":"d4e5f6a7","timestamp":"2026-11-10T08:07:06.100Z","customType":"ext","data":{"role":"user"}}`
	piAborted = `{"type":"message","id":"f6a7b8c9","parentId":"8525eceb","timestamp":"2026-11-10T08:07:06.000Z","message":{"role":"assistant","content":[],"stopReason":"aborted","errorMessage":"aborted","timestamp":1794298026000}}`
)

func TestPiLast(t *testing.T) {
	ctx := context.Background()
	for _, c := range []struct {
		name  string
		lines []string
		want  reply
	}{
		{"a plain turn", []string{piHeader, piModel, piSystem, piPrompt1, piReply1}, reply{"73544b94", "one"}},
		{"the final message after tools, whole",
			[]string{piHeader, piSystem, piPrompt1, piReply1, piPrompt2, piCall, piResult, piFinal, piCustom},
			reply{"8525eceb", "Found it.\n\nIt is fine."}},
		{"an aborted turn", []string{piHeader, piPrompt1, piReply1, piPrompt2, piAborted}, reply{"8525eceb", ""}},
		{"a turn with no text yet", []string{piHeader, piPrompt1, piReply1, piPrompt2}, reply{"8525eceb", ""}},
	} {
		if got := last(t, PiJSONL, c.lines...); got != c.want {
			t.Errorf("%s: %+v; want %+v", c.name, got, c.want)
		}
	}
	if _, err := Last(ctx, write(t, piHeader, piModel, piSystem), PiJSONL); !errors.Is(err, ErrNoTurn) {
		t.Errorf("no turn: %v", err)
	}
}

// A line too long to decode may be a turn's prompt: the read fails rather
// than give the turn before it the reply after it.
func TestLineTooLongFailsTheRead(t *testing.T) {
	big := strings.Replace(piPrompt2, `"content":"second"`, `"content":"`+strings.Repeat("x", 4096)+`"`, 1)
	path := write(t, piHeader, piPrompt1, piReply1, big, piFinal)
	if _, err := read(context.Background(), path, PiJSONL, 1, 1024, false); !errors.Is(err, ErrLineTooLong) {
		t.Fatalf("read past a line over its bound: %v", err)
	}
	turns, err := read(context.Background(), path, PiJSONL, 1, maxLine, false)
	if err != nil || len(turns) != 1 || turns[0].ID != "8525eceb" {
		t.Fatalf("read within the bound: %+v, %v", turns, err)
	}
	// Codex's turns are picked by their starts first, which a line too long
	// stops as well.
	big = strings.Replace(codexAsk1, `"text":"first"`, `"text":"`+strings.Repeat("x", 4096)+`"`, 1)
	path = write(t, codexMeta, codexStarted1, big, codexDone1)
	for _, steps := range []bool{false, true} {
		if _, err := read(context.Background(), path, CodexRollout, 2, 1024, steps); !errors.Is(err, ErrLineTooLong) {
			t.Fatalf("a Codex read past a line over its bound, steps %v: %v", steps, err)
		}
	}
}
