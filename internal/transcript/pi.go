package transcript

import (
	"encoding/json"
	"slices"
)

// piEntry is a line of Pi's and oh-my-pi's session file: a header, then one
// entry per line, each message whole.
type piEntry struct {
	Type    string `json:"type"`
	ID      string `json:"id"`
	Message struct {
		Role       string          `json:"role"`
		Content    json.RawMessage `json:"content"`
		ToolCallID string          `json:"toolCallId"`
		IsError    bool            `json:"isError"`
	} `json:"message"`
}

// piTurns reads Pi's and oh-my-pi's session file. A user message starts a
// turn, and its entry id names it; the turn's reply is the text of the last
// assistant message with any after it. Other entries (tool results, system
// prompts, model changes, extensions' messages) belong to the turn they
// follow, and the steps before the first user message to none. Its steps
// are the tools its assistant messages call, each failed as its result
// says, and their texts that are not the reply.
type piTurns struct {
	reply  string // what was read since the last user message: its turn's reply
	have   bool   // the reply's message is found
	steps  steps
	failed map[string]bool // by tool call, the results read so far
}

func (p *piTurns) line(b []byte) (Turn, bool) {
	var e piEntry
	if json.Unmarshal(b, &e) != nil || e.Type != "message" {
		return Turn{}, false
	}
	switch e.Message.Role {
	case "user":
		t := Turn{ID: e.ID, Prompts: []Prompt{{Text: words(e.Message.Content)}}, Reply: p.reply}
		p.steps.into(&t)
		*p = piTurns{steps: p.steps}
		return t, true
	case "assistant":
		reply := false
		if text := words(e.Message.Content); !p.have && text != "" {
			p.reply, p.have, reply = text, true, true
		}
		if p.steps.on {
			p.assistant(e.Message.Content, reply)
		}
	case "toolResult":
		if p.steps.on {
			if p.failed == nil {
				p.failed = map[string]bool{}
			}
			p.failed[e.Message.ToolCallID] = e.Message.IsError
		}
	}
	return Turn{}, false
}

// assistant takes the steps of an assistant message, last first: the tools
// it calls, and its texts unless they are the reply.
func (p *piTurns) assistant(content json.RawMessage, reply bool) {
	var blocks []struct {
		Type      string          `json:"type"`
		Text      string          `json:"text"`
		ID        string          `json:"id"`
		Name      string          `json:"name"`
		Arguments json.RawMessage `json:"arguments"`
	}
	_ = json.Unmarshal(content, &blocks)
	for _, b := range slices.Backward(blocks) {
		switch {
		case b.Type == "text" && b.Text != "" && !reply:
			p.steps.add(message(b.Text))
		case b.Type == "toolCall":
			s := call(b.Name, b.Arguments)
			failed, done := p.failed[b.ID]
			delete(p.failed, b.ID)
			s.Failed, s.Open = failed, !done
			p.steps.add(s)
		}
	}
}

// end leaves out the steps before the first user message.
func (p *piTurns) end() (Turn, bool) { return Turn{}, false }
