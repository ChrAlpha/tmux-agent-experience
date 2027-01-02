package transcript

import (
	"encoding/json"
	"slices"
	"time"
)

// piEntry is a line of Pi's and oh-my-pi's session file: a header, then one
// entry per line, each message whole.
type piEntry struct {
	Type      string `json:"type"`
	ID        string `json:"id"`
	Timestamp string `json:"timestamp"`
	Message   struct {
		Role       string          `json:"role"`
		Content    json.RawMessage `json:"content"`
		StopReason string          `json:"stopReason"`
	} `json:"message"`
}

// piTurns reads Pi's and oh-my-pi's session file. A user message starts a
// turn, and its entry id names it. The turn's reply is the text of its last
// assistant message once that message ends the turn: it calls no tool, as
// one whose stop reason is toolUse and whose blocks hold toolCall ones does;
// its updates are the text of each of its other assistant messages. Other
// entries (tool results, system prompts, model changes, extensions'
// messages) belong to the turn they follow, and the steps before the first
// user message to none. A turn lasts from its user message to its last
// assistant message or tool result.
type piTurns struct {
	// What was read since the last user message: its turn's assistant
	// messages, last first, and the time of the turn's last message.
	msgs  []piMessage
	until time.Time
}

// piMessage is an assistant message as far as tmag reads it.
type piMessage struct {
	text  string
	at    time.Time
	calls bool // it calls a tool, which the turn goes on with
}

func (p *piTurns) line(b []byte) (Turn, bool) {
	var e piEntry
	if json.Unmarshal(b, &e) != nil || e.Type != "message" {
		return Turn{}, false
	}
	at := when(e.Timestamp)
	switch e.Message.Role {
	case "user":
		t := Turn{ID: e.ID, Prompts: []Prompt{{Text: words(e.Message.Content), At: at}}, Since: at, Until: p.until}
		if t.Until.IsZero() {
			t.Until = at
		}
		msgs := p.msgs
		if len(msgs) > 0 && !msgs[0].calls {
			t.Reply, msgs = msgs[0].text, msgs[1:]
		}
		for _, m := range slices.Backward(msgs) {
			if m.text != "" {
				t.Updates = append(t.Updates, Update{Text: m.text, At: m.at})
			}
		}
		*p = piTurns{}
		return t, true
	case "assistant":
		p.msgs = append(p.msgs, piMessage{text: words(e.Message.Content), at: at, calls: callsTool(e.Message.StopReason, e.Message.Content)})
		fallthrough
	case "toolResult":
		if p.until.IsZero() {
			p.until = at
		}
	}
	return Turn{}, false
}

// callsTool reports whether an assistant message calls a tool: Pi writes
// the stop reason toolUse, and toolCall blocks, for one that does.
func callsTool(stop string, content json.RawMessage) bool {
	var blocks []struct {
		Type string `json:"type"`
	}
	_ = json.Unmarshal(content, &blocks)
	for _, b := range blocks {
		if b.Type == "toolCall" {
			return true
		}
	}
	return stop == "toolUse"
}

// end leaves out the steps before the first user message.
func (p *piTurns) end() (Turn, bool) { return Turn{}, false }
