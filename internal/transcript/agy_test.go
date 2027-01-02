package transcript

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"testing"
	"time"
)

// Steps as Antigravity CLI 1.5.25 writes them, one per line, numbered from
// 0: a prompt, a tool call and its result, responses, a background task's
// message, and what an interrupt and a denial leave.
func agyLine(i int, typ, status, at, extra string) string {
	source := map[string]string{"USER_INPUT": "USER_EXPLICIT", "SYSTEM_MESSAGE": "SYSTEM"}[typ]
	if source == "" {
		source = "MODEL"
	}
	return fmt.Sprintf(`{"step_index":%d,"source":%q,"type":%q,"status":%q,"created_at":"2026-12-10T06:%s"%s}`, i, source, typ, status, at, extra)
}

func agyAsk(i int, at, text string) string {
	return agyLine(i, "USER_INPUT", "DONE", at, fmt.Sprintf(`,"content":%q`,
		"<USER_REQUEST>\n"+text+"\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-10T14:41:55+08:00.\n</ADDITIONAL_METADATA>"))
}

func agySays(i int, at, text string) string {
	return agyLine(i, "PLANNER_RESPONSE", "DONE", at, fmt.Sprintf(`,"model":"gemini-4-neon-xhigh","input_tokens":3346,"output_tokens":35,"content":%q`, text))
}

func agyCalls(i int, at, text string) string {
	content := ""
	if text != "" {
		content = fmt.Sprintf(`,"content":%q`, text)
	}
	return agyLine(i, "PLANNER_RESPONSE", "DONE", at, `,"model":"gemini-4-neon-xhigh","thinking":"Run it."`+content+
		`,"tool_calls":[{"name":"run_command","args":{"CommandLine":"ls","WaitMsBeforeAsync":5000}}]`)
}

func agyRan(i int, status, at string) string {
	return agyLine(i, "GENERIC", status, at, `,"content":"Created At: 2026-12-10T14:42:08+08:00\nOutput: USER_INPUT PLANNER_RESPONSE"`)
}

func agyTask(i int, at, text string) string {
	return agyLine(i, "SYSTEM_MESSAGE", "DONE", at, fmt.Sprintf(`,"content":%q`,
		"The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-10T06:43:18Z sender=c1/task-6 priority=MESSAGE_PRIORITY_HIGH content="+text+"\n</SYSTEM_MESSAGE>"))
}

func agyTime(s string) time.Time { return at("2026-12-10T06:" + s) }

func TestAgyTurns(t *testing.T) {
	lines := []string{
		// A plain turn: its id is the step count past its prompt.
		agyAsk(0, "41:55Z", "first"), agySays(1, "41:56Z", "one"),
		// A turn that runs a tool, writing on its way, then answers.
		agyAsk(2, "42:00Z", "second\nin two lines"), agyCalls(3, "42:01Z", "Let me look."), agyRan(4, "DONE", "42:08Z"), agySays(5, "42:09Z", "Found it."),
		// A turn that starts a background command and ends waiting; the
		// command's end starts the next turn, at its message.
		agyAsk(6, "42:38Z", "third"), agyCalls(7, "42:38Z", ""), agyRan(8, "RUNNING", "42:47Z"), agySays(9, "42:58Z", "Waiting for it."),
		agyTask(10, "43:18Z", "Task finished with result:\nslept"), agySays(11, "43:18Z", "done"),
		// An interrupted response, and an interrupted tool.
		agyAsk(12, "46:29Z", "essay"), agyLine(13, "PLANNER_RESPONSE", "CANCELED", "46:29Z", `,"thinking":"Hm."`),
		agyAsk(14, "47:32Z", "sleep"), agyCalls(15, "47:32Z", ""), agyRan(16, "CANCELED", "47:37Z"),
		// A denied tool, then a turn that a notice joins as it starts.
		agyAsk(17, "49:49Z", "touch"), agyCalls(18, "49:50Z", ""), agyRan(19, "ERROR", "49:53Z"),
		agyAsk(20, "51:23Z", "delta"), agyTask(21, "51:23Z", "[Notice] All your subagents have been stopped."), agySays(22, "51:24Z", "delta"),
	}
	turn := func(id, since, until string, prompts []Prompt, reply string, updates ...Update) Turn {
		t := Turn{ID: id, Prompts: prompts, Reply: reply, Since: agyTime(since), Until: agyTime(until)}
		if len(updates) > 0 {
			t.Updates = updates
		}
		return t
	}
	want := []Turn{
		turn("1", "41:55Z", "41:56Z", []Prompt{{Text: "first", At: agyTime("41:55Z")}}, "one"),
		turn("3", "42:00Z", "42:09Z", []Prompt{{Text: "second\nin two lines", At: agyTime("42:00Z")}}, "Found it.", Update{Text: "Let me look.", At: agyTime("42:01Z")}),
		turn("7", "42:38Z", "42:58Z", []Prompt{{Text: "third", At: agyTime("42:38Z")}}, "Waiting for it."),
		turn("10", "43:18Z", "43:18Z", []Prompt{{Text: "Task finished with result:\nslept", From: "task", At: agyTime("43:18Z")}}, "done"),
		turn("13", "46:29Z", "46:29Z", []Prompt{{Text: "essay", At: agyTime("46:29Z")}}, ""),
		turn("15", "47:32Z", "47:37Z", []Prompt{{Text: "sleep", At: agyTime("47:32Z")}}, ""),
		turn("18", "49:49Z", "49:53Z", []Prompt{{Text: "touch", At: agyTime("49:49Z")}}, ""),
		turn("21", "51:23Z", "51:24Z", []Prompt{{Text: "delta", At: agyTime("51:23Z")}, {Text: "[Notice] All your subagents have been stopped.", From: "task", At: agyTime("51:23Z")}}, "delta"),
	}
	same(t, "every turn", turnsOf(t, AgyJSONL, MaxTurns, lines...), want)
	same(t, "the last two", turnsOf(t, AgyJSONL, 2, lines...), want[len(want)-2:])
	if got := last(t, AgyJSONL, lines[:6]...); got != (reply{"3", "Found it."}) {
		t.Errorf("the last turn: %+v", got)
	}
	// A running turn: its tool runs, or its prompt waits for the model.
	running := turn("3", "42:00Z", "42:08Z", []Prompt{{Text: "second\nin two lines", At: agyTime("42:00Z")}}, "", Update{Text: "Let me look.", At: agyTime("42:01Z")})
	same(t, "a turn whose tool runs", turnsOf(t, AgyJSONL, 1, lines[:5]...), []Turn{running})
	same(t, "a turn just prompted", turnsOf(t, AgyJSONL, 1, lines[:3]...), []Turn{turn("3", "42:00Z", "42:00Z", []Prompt{{Text: "second\nin two lines", At: agyTime("42:00Z")}}, "")})
	// Prompts written together before an execution begins are its own, and
	// its id is past them.
	same(t, "two prompts that start one turn", turnsOf(t, AgyJSONL, 1, append(lines[:2], agyAsk(2, "42:00Z", "a"), agyAsk(3, "42:00Z", "b"), agySays(4, "42:01Z", "ab"))...),
		[]Turn{turn("4", "42:00Z", "42:01Z", []Prompt{{Text: "a", At: agyTime("42:00Z")}, {Text: "b", At: agyTime("42:00Z")}}, "ab")})
	// A prompt written without Antigravity CLI's tags is whole.
	bare := agyLine(0, "USER_INPUT", "DONE", "41:55Z", `,"content":"plain </USER_REQUEST>"`)
	same(t, "a prompt without tags", turnsOf(t, AgyJSONL, 1, bare), []Turn{turn("1", "41:55Z", "41:55Z", []Prompt{{Text: "plain </USER_REQUEST>", At: agyTime("41:55Z")}}, "")})
	if _, err := Last(context.Background(), write(t, agyCalls(0, "41:55Z", "orphan")), AgyJSONL); !errors.Is(err, ErrNoTurn) {
		t.Errorf("a transcript without a turn's start: %v", err)
	}
}

func TestAgyTurnsPageBack(t *testing.T) {
	const total = 2*MaxTurns + 5
	var lines []string
	for i := range total {
		lines = append(lines, agyAsk(4*i, fmt.Sprintf("%02d:00Z", i), fmt.Sprintf("go %d", i)), agyCalls(4*i+1, fmt.Sprintf("%02d:10Z", i), fmt.Sprintf("on it %d", i)),
			agyRan(4*i+2, "DONE", fmt.Sprintf("%02d:15Z", i)), agySays(4*i+3, fmt.Sprintf("%02d:20Z", i), fmt.Sprintf("done %d", i)))
	}
	path := write(t, lines...)
	ctx := context.Background()
	before := ""
	for _, want := range []struct {
		first, last int
		earlier     bool
	}{{total - MaxTurns, total - 1, true}, {total - 2*MaxTurns, total - MaxTurns - 1, true}, {0, total - 2*MaxTurns - 1, false}} {
		got, earlier, err := Turns(ctx, path, AgyJSONL, MaxTurns, before)
		if err != nil || len(got) != want.last-want.first+1 || earlier != want.earlier {
			t.Fatalf("before %q: %d turns, earlier %v, %v", before, len(got), earlier, err)
		}
		for k, tn := range got {
			i := want.first + k
			if tn.ID != strconv.Itoa(4*i+1) || tn.Reply != fmt.Sprintf("done %d", i) || len(tn.Updates) != 1 || tn.Updates[0].Text != fmt.Sprintf("on it %d", i) ||
				len(tn.Prompts) != 1 || tn.Prompts[0].Text != fmt.Sprintf("go %d", i) {
				t.Errorf("turn %d: %+v", i, tn)
			}
		}
		before = got[0].ID
	}
	if got, err := Whole(ctx, path, AgyJSONL, "13"); err != nil || got.ID != "13" || got.Reply != "done 3" {
		t.Errorf("a turn older than the last %d, whole: %+v, %v", MaxTurns, got, err)
	}
	if _, _, err := Turns(ctx, path, AgyJSONL, MaxTurns, "2"); !errors.Is(err, ErrNoTurn) {
		t.Errorf("before a step that names no turn: %v", err)
	}
}
