package transcript

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"

	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// codexLine is a line of Codex's rollout as far as tmag reads it: an event
// that names the turn it belongs to.
type codexLine struct {
	Timestamp string `json:"timestamp"`
	Type      string `json:"type"`
	Payload   struct {
		Type             string    `json:"type"`
		TurnID           string    `json:"turn_id"`
		LastAgentMessage *string   `json:"last_agent_message"`
		Item             codexItem `json:"item"`
	} `json:"payload"`
}

type codexItem struct {
	Type      string          `json:"type"`
	Phase     string          `json:"phase"`
	Content   json.RawMessage `json:"content"`
	Namespace string          `json:"namespace"`
	Name      string          `json:"name"`
	Kind      string          `json:"kind"`
	Output    json.RawMessage `json:"output"`
}

// Codex escapes only these three characters, once, inside its envelope.
var codexUnescape = strings.NewReplacer("&lt;", "<", "&gt;", ">", "&amp;", "&")

// Before Codex 0.180 standalone tool outputs lack kind. Only tmag's send
// and Codex's own enveloped prompts identify delegations there. The source
// is a display label from history, never proof of a caller.
func (item codexItem) delegation() (Prompt, bool) {
	if item.Kind != "" && item.Kind != "delegation" {
		return Prompt{}, false
	}
	var text string
	if json.Unmarshal(item.Output, &text) != nil || strings.TrimSpace(text) == "" {
		return Prompt{}, false
	}
	if (item.Namespace == "codex_tui" || item.Namespace == "codex_app") &&
		(item.Name == "send_message_to_thread" || item.Name == "create_thread") {
		body, opened := strings.CutPrefix(text, "<codex_delegation>\n  <source_thread_id>")
		source, input, found := strings.Cut(body, "</source_thread_id>\n  <input>")
		input, closed := strings.CutSuffix(input, "</input>\n</codex_delegation>")
		if opened && found && closed && session.ValidID(source) {
			return Prompt{From: "codex " + source, Text: codexUnescape.Replace(input)}, true
		}
	}
	tmag := item.Namespace == "tmag" && item.Name == "send"
	if tmag && strings.HasPrefix(text, "[tmag] Notice: ") {
		return Prompt{From: "tmag", Text: text}, true
	}
	return Prompt{From: "peer", Text: text}, tmag || item.Kind == "delegation"
}

// decode reads b into l, if b is an event that names a turn.
func (l *codexLine) decode(b []byte) bool {
	return json.Unmarshal(b, l) == nil && l.Type == "event_msg" && l.Payload.TurnID != ""
}

// codexStarts reads the starts of a rollout's turns alone: a turn of each
// task_started.
type codexStarts struct{}

func (codexStarts) line(b []byte) (Turn, bool) {
	var l codexLine
	if !bytes.Contains(b, []byte(`"task_started"`)) || !l.decode(b) || l.Payload.Type != "task_started" {
		return Turn{}, false
	}
	return Turn{ID: l.Payload.TurnID}, true
}

func (codexStarts) end() (Turn, bool) { return Turn{}, false }

// codexTurns reads Codex's rollout: task_started starts a turn, each prompt
// is a UserMessage or a delegation, each update an AgentMessage item of the
// commentary phase, and task_complete ends it with the agent's last
// message, or turn_aborted with none. Every event names its turn, and the
// turns' events may interleave: an item of a turn that was interrupted can
// complete while the next one runs. So a read picks the turns it reads by
// their starts first (codexStarts), then gives every turn at its start, the
// picked ones whole, their events wherever they are. A turn lasts from its
// start to the last event that names it.
type codexTurns struct {
	picked map[string]bool  // the turns read whole
	open   map[string]*Turn // those of them read but not to their start yet, prompts and updates last first
}

func (c *codexTurns) line(b []byte) (Turn, bool) {
	var l codexLine
	if !bytes.Contains(b, []byte(`"task_started"`)) && !bytes.Contains(b, []byte(`"item_completed"`)) &&
		!bytes.Contains(b, []byte(`"task_complete"`)) && !bytes.Contains(b, []byte(`"turn_aborted"`)) {
		return Turn{}, false // most lines are long and of no interest: skip decoding
	}
	if !l.decode(b) {
		return Turn{}, false
	}
	id, at := l.Payload.TurnID, when(l.Timestamp)
	t := c.open[id]
	if t == nil && c.picked[id] {
		if c.open == nil {
			c.open = map[string]*Turn{}
		}
		t = &Turn{ID: id, Until: at}
		c.open[id] = t
	}
	switch {
	case l.Payload.Type == "task_started":
		delete(c.open, id)
		if t == nil {
			return Turn{ID: id}, true // a turn not picked
		}
		done := *t
		done.Since = at
		done.Prompts = reversed(done.Prompts)
		slices.Reverse(done.Updates)
		return done, true
	case t == nil:
	case l.Payload.Type == "task_complete" && l.Payload.LastAgentMessage != nil:
		t.Reply = *l.Payload.LastAgentMessage
	case l.Payload.Type != "item_completed":
	case l.Payload.Item.Type == "UserMessage":
		t.Prompts = append(t.Prompts, Prompt{Text: words(l.Payload.Item.Content), At: at})
	case l.Payload.Item.Type == "FunctionCallOutput":
		if p, ok := l.Payload.Item.delegation(); ok {
			p.At = at
			t.Prompts = append(t.Prompts, p)
		}
	case l.Payload.Item.Type == "AgentMessage" && l.Payload.Item.Phase == "commentary":
		if text := codexText(l.Payload.Item.Content); text != "" {
			t.Updates = append(t.Updates, Update{Text: text, At: at})
		}
	}
	return Turn{}, false
}

// end leaves out the turns whose start the transcript does not hold.
func (c *codexTurns) end() (Turn, bool) { return Turn{}, false }

// codexText is the text of an agent message's content, whose blocks are
// Text ones.
func codexText(raw json.RawMessage) string {
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	_ = json.Unmarshal(raw, &blocks)
	var texts []string
	for _, b := range blocks {
		if b.Type == "Text" && b.Text != "" {
			texts = append(texts, b.Text)
		}
	}
	return strings.Join(texts, "\n\n")
}
