package transcript

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
)

// agyStep is a line of Antigravity CLI's transcript: one step of the
// conversation, whole.
type agyStep struct {
	Index     int               `json:"step_index"`
	Type      string            `json:"type"`
	Status    string            `json:"status"`
	CreatedAt string            `json:"created_at"`
	Content   string            `json:"content"`
	ToolCalls []json.RawMessage `json:"tool_calls"`
}

// ends says whether the step ends an execution: a model response that
// calls no tool, or a step an interrupt cancelled or a denial failed.
func (s agyStep) ends() bool {
	return s.Status == "CANCELED" || s.Status == "ERROR" ||
		s.Type == "PLANNER_RESPONSE" && s.Status == "DONE" && len(s.ToolCalls) == 0
}

// agyTurns reads Antigravity CLI's transcript (1.5). A turn is an
// execution: it starts at a USER_INPUT step, the person's prompt, or a
// SYSTEM_MESSAGE one, a background task's or a subagent's message, that
// opens the transcript or follows an execution's end, and lasts until the
// next one does. Its id is the step count the execution began with, which
// its hooks name it by: past the prompts it starts with, which are written
// before it begins, and at the message that starts it, which is written
// after. Its reply is the content of its last model response once that
// response ends it, calling no tool; its updates are the content of its
// other model responses.
type agyTurns struct {
	continuations []int
	steps         []agyStep // the turn's steps read so far, last first, past its start
	start         *agyStep  // the step read last, when it may start the turn
}

func (a *agyTurns) line(b []byte) (Turn, bool) {
	var s agyStep
	if json.Unmarshal(b, &s) != nil || s.Type == "" {
		return Turn{}, false
	}
	if s.Type != "USER_INPUT" && s.Type != "PLANNER_RESPONSE" && s.Type != "SYSTEM_MESSAGE" {
		s.Content = "" // a tool's result, which no turn shows
	}
	var t Turn
	started := false
	if a.start != nil {
		// Alt+M can append a prompt after a DONE response with no tools.
		// Only a further invocation in that execution joins the two.
		continued := s.Status == "DONE" && a.start.Type == "USER_INPUT" && s.Index+1 == a.start.Index && slices.Contains(a.continuations, a.start.Index)
		if s.ends() && !continued {
			t, started = a.turn(), true
			a.start, a.steps = nil, nil
		} else {
			a.steps = append(a.steps, *a.start)
			a.start = nil
		}
	}
	if s.Type == "USER_INPUT" || s.Type == "SYSTEM_MESSAGE" {
		a.start = &s
	} else {
		a.steps = append(a.steps, s)
	}
	return t, started
}

// end gives the turn that opens the transcript.
func (a *agyTurns) end() (Turn, bool) {
	if a.start == nil {
		return Turn{}, false
	}
	return a.turn(), true
}

// turn is the turn a.start starts, with the steps read after it.
func (a *agyTurns) turn() Turn {
	steps := slices.Clone(a.steps)
	slices.Reverse(steps)
	steps = append([]agyStep{*a.start}, steps...)
	id := steps[0].Index
	for _, s := range steps {
		if s.Type != "USER_INPUT" {
			break
		}
		id = s.Index + 1
	}
	t := Turn{ID: strconv.Itoa(id), Since: when(steps[0].CreatedAt), Until: when(steps[len(steps)-1].CreatedAt)}
	reply := -1
	for i, s := range steps {
		switch s.Type {
		case "USER_INPUT":
			reply = -1 // any earlier response preceded an immediate input
		case "PLANNER_RESPONSE":
			reply = i
		}
	}
	if reply >= 0 && (steps[reply].Status != "DONE" || len(steps[reply].ToolCalls) > 0) {
		reply = -1
	}
	for i, s := range steps {
		switch {
		case s.Type == "USER_INPUT":
			t.Prompts = append(t.Prompts, Prompt{Text: request(s.Content), At: when(s.CreatedAt)})
		case s.Type == "SYSTEM_MESSAGE":
			t.Prompts = append(t.Prompts, Prompt{Text: notice(s.Content), From: "task", At: when(s.CreatedAt)})
		case i == reply:
			t.Reply = s.Content
		case s.Content != "":
			t.Updates = append(t.Updates, Update{Text: s.Content, At: when(s.CreatedAt)})
		}
	}
	return t
}

// request is the prompt a USER_INPUT step holds: Antigravity CLI writes it
// between USER_REQUEST tags, before metadata of its own.
func request(s string) string {
	rest, ok := strings.CutPrefix(s, "<USER_REQUEST>\n")
	if end := strings.LastIndex(rest, "\n</USER_REQUEST>"); ok && end >= 0 {
		return rest[:end]
	}
	return s
}

// notice is the message a SYSTEM_MESSAGE step holds: Antigravity CLI
// writes it after its sender, as content=, between SYSTEM_MESSAGE tags.
func notice(s string) string {
	_, msg, ok := strings.Cut(s, "\n<SYSTEM_MESSAGE>\n")
	if !ok {
		return s
	}
	msg = strings.TrimSuffix(msg, "\n</SYSTEM_MESSAGE>")
	if _, text, ok := strings.Cut(msg, " content="); ok {
		return text
	}
	return msg
}
