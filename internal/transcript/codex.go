package transcript

import (
	"bytes"
	"encoding/json"
	"maps"
	"slices"
	"strings"
)

// codexTurns reads Codex's rollout: task_started starts a turn, each prompt
// is a UserMessage item of it, and task_complete ends it with the agent's
// last message. Its steps are its other items: the agent's messages on the
// way, the commands it ran, the files it changed, and the tools it called.
type codexTurns struct {
	turn  Turn // the turn being read, its prompts last first
	steps steps
}

// codexItem is an item a rollout says a turn completed, as far as tmag
// reads it.
type codexItem struct {
	Type      string                     `json:"type"`
	Content   json.RawMessage            `json:"content"`
	Phase     string                     `json:"phase"`
	Command   json.RawMessage            `json:"command"`
	Status    string                     `json:"status"`
	ExitCode  *int                       `json:"exit_code"`
	Changes   map[string]json.RawMessage `json:"changes"`
	Server    string                     `json:"server"`
	Tool      string                     `json:"tool"`
	Arguments json.RawMessage            `json:"arguments"`
	Result    json.RawMessage            `json:"result"`
	Query     string                     `json:"query"`
	Path      string                     `json:"path"`
	Kind      string                     `json:"kind"`
	AgentPath string                     `json:"agent_path"`
}

func (c *codexTurns) line(b []byte) (Turn, bool) {
	items := []byte(`"UserMessage"`)
	if c.steps.on {
		items = []byte(`"item_completed"`)
	}
	if !bytes.Contains(b, []byte(`"task_started"`)) && !bytes.Contains(b, []byte(`"task_complete"`)) &&
		!bytes.Contains(b, items) {
		return Turn{}, false // most lines are long and of no interest: skip decoding
	}
	var e struct {
		Type    string `json:"type"`
		Payload struct {
			Type             string    `json:"type"`
			TurnID           string    `json:"turn_id"`
			LastAgentMessage *string   `json:"last_agent_message"`
			Item             codexItem `json:"item"`
		} `json:"payload"`
	}
	if json.Unmarshal(b, &e) != nil || e.Type != "event_msg" || e.Payload.TurnID == "" {
		return Turn{}, false
	}
	id := e.Payload.TurnID
	if c.turn.ID != id {
		c.turn = Turn{ID: id} // a turn whose start the transcript did not hold is left out
		c.steps = steps{on: c.steps.on}
	}
	switch e.Payload.Type {
	case "task_complete":
		if e.Payload.LastAgentMessage != nil {
			c.turn.Reply = *e.Payload.LastAgentMessage
		}
	case "item_completed":
		if e.Payload.Item.Type == "UserMessage" {
			c.turn.Prompts = append(c.turn.Prompts, Prompt{Text: words(e.Payload.Item.Content)})
		} else if s, ok := c.step(e.Payload.Item); ok {
			c.steps.add(s)
		}
	case "task_started":
		t := c.turn
		t.Prompts = reversed(t.Prompts)
		c.steps.into(&t)
		c.turn = Turn{}
		return t, true
	}
	return Turn{}, false
}

// step is the step an item is, if it is one: the turn's final message is its
// reply, and reasoning, compaction and the like are none.
func (c *codexTurns) step(it codexItem) (Step, bool) {
	failed := it.Status == "failed" || it.Status == "declined"
	switch it.Type {
	case "AgentMessage":
		text := codexText(it.Content)
		if it.Phase == "final_answer" || (it.Phase == "" && text == c.turn.Reply) || text == "" {
			return Step{}, false
		}
		return message(text), true
	case "CommandExecution":
		return Step{Kind: StepCommand, Subject: codexCommand(it.Command), Failed: failed || (it.ExitCode != nil && *it.ExitCode != 0)}, true
	case "FileChange":
		return Step{Kind: StepEdit, Subject: line(strings.Join(slices.Sorted(maps.Keys(it.Changes)), ", ")), Failed: failed}, true
	case "McpToolCall":
		var result struct {
			IsError bool `json:"isError"`
		}
		_ = json.Unmarshal(it.Result, &result)
		return Step{Kind: StepTool, Tool: it.Server + "." + it.Tool, Subject: subject(it.Arguments), Failed: failed || result.IsError}, true
	case "WebSearch":
		return Step{Kind: StepTool, Tool: "web_search", Subject: line(it.Query), Failed: failed}, true
	case "ImageView":
		return Step{Kind: StepTool, Tool: "view_image", Subject: line(it.Path)}, true
	case "SubAgentActivity":
		if it.Kind == "started" {
			return Step{Kind: StepTool, Tool: "spawn_agent", Subject: line(it.AgentPath)}, true
		}
	}
	return Step{}, false
}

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
		if (b.Type == "Text" || b.Type == "text") && b.Text != "" {
			texts = append(texts, b.Text)
		}
	}
	return strings.Join(texts, "\n\n")
}

// codexCommand is the command an item ran, as one line: the script a shell
// was given with -c or -lc, or else its words.
func codexCommand(raw json.RawMessage) string {
	var words []string
	if json.Unmarshal(raw, &words) != nil {
		var s string
		_ = json.Unmarshal(raw, &s)
		return line(s)
	}
	if len(words) == 3 && (words[1] == "-lc" || words[1] == "-c") {
		return line(words[2])
	}
	return line(strings.Join(words, " "))
}

// end leaves out a turn whose start the transcript does not hold.
func (c *codexTurns) end() (Turn, bool) { return Turn{}, false }
