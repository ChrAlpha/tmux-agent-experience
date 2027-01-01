package adapter

import (
	"bytes"
	"fmt"
	"io"
	"strconv"
)

// Antigravity CLI reports through hooks of its own (plugins/agy/tmag), in
// fields and events of its own, which Antigravity CLI 1.5 was seen to send:
// camelCase fields, a conversation for a session, and an execution, from the
// first model call PreInvocation announces to Stop, for a turn. Its hooks
// report no prompt, no session's end, no permission dialog and no
// interrupt: an execution an interrupt or a denied call ends reports
// nothing at all.

// agyPayload is the subset of Antigravity CLI's hook input tmag reads,
// under its own names. Like Payload it has no field for content: the
// prompt (lastUserInput) and a tool call's arguments are passed over.
type agyPayload struct {
	HookEventName string `json:"hookEventName"`
	// Conversation is the conversation the event is about: a subagent's
	// own, whose Root is the conversation that started it.
	Conversation string `json:"conversationId"`
	Root         string `json:"rootConversationId"`
	Cwd          string `json:"cwd"`
	// TranscriptPath is where Antigravity CLI writes the conversation's
	// steps: a path, not content.
	TranscriptPath string `json:"transcriptPath"`
	// TerminationReason is why a Stop's execution ended (NO_TOOL_CALL,
	// ERROR, ...), and Error why it failed.
	TerminationReason string  `json:"terminationReason"`
	Error             string  `json:"error"`
	ToolCall          agyCall `json:"toolCall"`
	// InvocationNum counts an execution's model calls from 0, and
	// InitialNumSteps is the conversation's count of steps when the
	// execution began, which names its turn.
	InvocationNum   int `json:"invocationNum"`
	InitialNumSteps int `json:"initialNumSteps"`
}

// agyCall is the tool call a tool event is about.
type agyCall struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// textField is the string field of a that key names, nil if none.
func (a *agyPayload) textField(key []byte) *string {
	for _, f := range []struct {
		name  string
		field *string
	}{
		{"hookEventName", &a.HookEventName},
		{"conversationId", &a.Conversation},
		{"rootConversationId", &a.Root},
		{"cwd", &a.Cwd},
		{"transcriptPath", &a.TranscriptPath},
		{"terminationReason", &a.TerminationReason},
		{"error", &a.Error},
	} {
		if named(key, f.name) {
			return f.field
		}
	}
	return nil
}

// decodeAgy reads an Antigravity CLI payload of at most limit bytes from r,
// as encoding/json decodes it into an agyPayload, holding nothing else of it.
func decodeAgy(r io.Reader, limit int64) (agyPayload, error) {
	var a agyPayload
	err := (&decoder{src: r, limit: limit}).payload(func(d *decoder, key []byte) error {
		switch {
		case named(key, "invocationNum"):
			return d.integer(&a.InvocationNum)
		case named(key, "initialNumSteps"):
			return d.integer(&a.InitialNumSteps)
		case named(key, "toolCall"):
			return d.agyCall(&a.ToolCall)
		}
		if s := a.textField(key); s != nil {
			return d.text(s)
		}
		return d.skip(1) // inside the payload
	})
	return a, err
}

// agyCall reads a tool call into c, which null leaves as it is.
func (d *decoder) agyCall(c *agyCall) error {
	b, err := d.next()
	switch {
	case err != nil:
		return err
	case b == 'n':
		return d.literal("null")
	case b != '{':
		return d.unexpected("an object")
	}
	return d.object(func(key []byte) error {
		switch {
		case named(key, "id"):
			return d.text(&c.ID)
		case named(key, "name"):
			return d.text(&c.Name)
		}
		return d.skip(2) // inside the payload and the call
	})
}

// payload is a in the vocabulary tmag maps: the session is the root
// conversation, and a subagent's conversation its agent_id, whose
// transcript is its own, not the session's. Only an execution's first
// model call names a turn.
func (a agyPayload) payload() (Payload, error) {
	p := Payload{
		HookEventName:  a.HookEventName,
		SessionID:      a.Conversation,
		Cwd:            a.Cwd,
		TranscriptPath: a.TranscriptPath,
		StopReason:     a.TerminationReason,
		Error:          a.Error,
		ToolName:       a.ToolCall.Name,
		ToolUseID:      a.ToolCall.ID,
	}
	if a.Root != "" && a.Root != a.Conversation {
		p.SessionID, p.AgentID, p.TranscriptPath = a.Root, a.Conversation, ""
	}
	if a.HookEventName == "PreInvocation" {
		if a.InvocationNum == 0 {
			p.TurnID = strconv.Itoa(a.InitialNumSteps)
		} else if a.InvocationNum > 0 && a.InitialNumSteps > 0 && p.AgentID == "" {
			p.AgyContinuation = a.InitialNumSteps
		}
	}
	if p.SessionID == "" || p.HookEventName == "" {
		return p, fmt.Errorf("hook payload lacks conversationId or hookEventName")
	}
	p.bound()
	return p, nil
}

// DecodeAgy parses an Antigravity CLI hook payload and bounds what it keeps.
func DecodeAgy(data []byte) (Payload, error) {
	return DecodeAgyReader(bytes.NewReader(data), int64(len(data)))
}

// DecodeAgyReader parses an Antigravity CLI hook payload of at most
// maxBytes bytes from r, as DecodeReader parses the others.
func DecodeAgyReader(r io.Reader, maxBytes int64) (Payload, error) {
	a, err := decodeAgy(r, maxBytes)
	if err != nil {
		return Payload{}, fmt.Errorf("decode hook payload: %w", err)
	}
	return a.payload()
}

// mapAgy maps Antigravity CLI's events. A subagent's own session start and
// first model call start it, and its Stop ends it; its tool calls are the
// session's. Stop ends the main agent's turn, failed when its execution
// ended on an error.
func mapAgy(p Payload) Transition {
	sub := p.AgentID != ""
	switch p.HookEventName {
	case "SessionStart":
		if sub {
			return spawn(p)
		}
		return started(p)
	case "PreInvocation":
		switch {
		case p.TurnID == "":
			// The agent asks its model again: its calls are settled.
			tr := settle(p)
			tr.AgyContinuation = p.AgyContinuation
			return tr
		case sub:
			return spawn(p)
		}
		return promptSubmitted(p)
	case "PreToolUse":
		return start(p)
	case "PostToolUse":
		return finish(p)
	case "Stop":
		if sub {
			return reap(p)
		}
		if p.StopReason == "ERROR" {
			return Transition{Action: Set, State: Idle, Kind: KindError, Turn: turn(p), Reason: p.Error, KeepSubagents: true}
		}
		return Transition{Action: Set, State: Idle, Turn: turn(p)}
	}
	return Transition{}
}
