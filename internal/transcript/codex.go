package transcript

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"maps"
	"path/filepath"
	"slices"
	"strings"

	"github.com/ChrAlpha/tmux-agent-experience/internal/contextio"
)

// codexTurns reads Codex's rollout: task_started starts a turn, each prompt
// is a UserMessage item of it, and task_complete ends it with the agent's
// last message. Its steps are its other items: the agent's messages on the
// way, the commands it ran, the files it changed, and the tools it called.
// Every line names its turn, and the turns' lines may interleave: a command
// of a turn that was interrupted can complete while the next one runs. So
// the read first picks the turns it gives, by their starts, and then reads
// each of those whole, its lines wherever they are, until its start.
type codexTurns struct {
	picked map[string]bool       // the turns the read gives
	open   map[string]*codexTurn // those of them read but not to their start yet
	steps  bool                  // the read asked for steps
}

// codexTurn is a turn being read: its prompts last first, and its steps.
type codexTurn struct {
	turn  Turn
	steps steps
}

// codexPick picks the turns a read of n gives in the rollout r holds, of
// size bytes and lines of at most max: the last n whose start it holds,
// unless a line too long to hold comes first, which fails the read.
func codexPick(ctx context.Context, r io.ReaderAt, size, max int64, n int) (map[string]bool, error) {
	picked := map[string]bool{}
	long := false
	err := contextio.Backward(ctx, r, size, max, func(b []byte, _ int64) bool {
		if b == nil {
			long = true
			return true
		}
		if !bytes.Contains(b, []byte(`"task_started"`)) {
			return false
		}
		var e struct {
			Type    string `json:"type"`
			Payload struct {
				Type   string `json:"type"`
				TurnID string `json:"turn_id"`
			} `json:"payload"`
		}
		if json.Unmarshal(b, &e) == nil && e.Type == "event_msg" && e.Payload.Type == "task_started" && e.Payload.TurnID != "" {
			picked[e.Payload.TurnID] = true
		}
		return len(picked) == n
	})
	if err == nil && long {
		err = ErrLineTooLong
	}
	return picked, err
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
	if c.steps {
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
	if !c.picked[id] {
		return Turn{}, false
	}
	t, ok := c.open[id]
	if !ok {
		if c.open == nil {
			c.open = map[string]*codexTurn{}
		}
		t = &codexTurn{turn: Turn{ID: id}, steps: steps{on: c.steps}}
		c.open[id] = t
	}
	switch e.Payload.Type {
	case "task_complete":
		if e.Payload.LastAgentMessage != nil {
			t.turn.Reply = *e.Payload.LastAgentMessage
		}
	case "item_completed":
		if e.Payload.Item.Type == "UserMessage" {
			t.turn.Prompts = append(t.turn.Prompts, Prompt{Text: words(e.Payload.Item.Content)})
		} else if s, ok := t.step(e.Payload.Item); ok {
			t.steps.add(s)
		}
	case "task_started":
		delete(c.open, id)
		done := t.turn
		done.Prompts = reversed(done.Prompts)
		t.steps.into(&done)
		return done, true
	}
	return Turn{}, false
}

// step is the step an item is, if it is one: the turn's final message is its
// reply, and reasoning, compaction and the like are none.
func (t *codexTurn) step(it codexItem) (Step, bool) {
	failed := it.Status == "failed" || it.Status == "declined"
	switch it.Type {
	case "AgentMessage":
		text := codexText(it.Content)
		if it.Phase == "final_answer" || (it.Phase == "" && text == t.turn.Reply) || text == "" {
			return Step{}, false
		}
		return message(text), true
	case "CommandExecution":
		return Step{Kind: StepCommand, Subject: codexCommand(it.Command), Failed: failed || (it.ExitCode != nil && *it.ExitCode != 0)}, true
	case "FileChange":
		return Step{Kind: StepEdit, Subject: codexFiles(it.Changes), Failed: failed}, true
	case "McpToolCall":
		var result struct {
			IsError bool `json:"isError"`
		}
		_ = json.Unmarshal(it.Result, &result)
		return Step{Kind: StepTool, Tool: cutTo(it.Server+"."+it.Tool, maxTool), Subject: subject(it.Arguments), Failed: failed || result.IsError}, true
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

// codexFiles are the files a change changed, as one line: each by its path,
// and the path it moved to after it.
func codexFiles(changes map[string]json.RawMessage) string {
	var files []string
	for _, path := range slices.Sorted(maps.Keys(changes)) {
		var c struct {
			MovePath string `json:"move_path"`
		}
		_ = json.Unmarshal(changes[path], &c)
		if c.MovePath != "" {
			path += " → " + c.MovePath
		}
		files = append(files, path)
	}
	return line(strings.Join(files, ", "))
}

// shells are the programs whose -c or -lc script is the command Codex ran.
var shells = []string{"bash", "sh", "zsh", "dash", "ksh"}

// codexCommand is the command an item ran, as one line: the script a shell
// was given with -c or -lc, or else its words.
func codexCommand(raw json.RawMessage) string {
	var words []string
	if json.Unmarshal(raw, &words) != nil {
		var s string
		_ = json.Unmarshal(raw, &s)
		return line(s)
	}
	if len(words) == 3 && slices.Contains(shells, filepath.Base(words[0])) && (words[1] == "-lc" || words[1] == "-c") {
		return line(words[2])
	}
	return line(strings.Join(words, " "))
}

// end leaves out the turns whose start the transcript does not hold.
func (c *codexTurns) end() (Turn, bool) { return Turn{}, false }
