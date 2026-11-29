package transcript

import (
	"encoding/json"
	"slices"
	"strings"
)

// claudeEntry is a line of Claude Code's JSONL transcript. Each content block
// of an assistant message is a line of its own; every user entry, prompt or
// tool result, names the prompt whose turn it belongs to.
type claudeEntry struct {
	Type        string       `json:"type"`
	IsSidechain bool         `json:"isSidechain"`
	IsMeta      bool         `json:"isMeta"`
	PromptID    string       `json:"promptId"`
	Origin      claudeOrigin `json:"origin"`
	Attachment  struct {
		Type   string          `json:"type"`
		Prompt json.RawMessage `json:"prompt"`
		Origin claudeOrigin    `json:"origin"`
	} `json:"attachment"`
	Message struct {
		ID      string          `json:"id"`
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

// claudeOrigin is where a prompt came from: the person (human), a
// background task's notice (task-notification), or a message another
// session sent (peer), whose sender it names and whose text it carries.
type claudeOrigin struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
	Body string `json:"body"`
}

// claudeBlock is a content block of a message, as far as tmag reads it: a
// text, a tool's use, or a tool's result.
type claudeBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Input     json.RawMessage `json:"input"`
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
}

// blocks are the entry's content blocks; ok is false when its content is
// no list of them, a prompt's string say.
func (e claudeEntry) blocks() (b []claudeBlock, ok bool) {
	return b, json.Unmarshal(e.Message.Content, &b) == nil
}

// claudeTurns reads Claude Code's JSONL transcript. A turn is the run of
// user entries that name the same prompt, as the hooks name it, with the
// assistant entries after each; its reply is the text of the last assistant
// message with any after its last user entry. Its prompts are its user
// entries with an origin, a peer's message (a meta entry), and the
// queued_command attachments of prompts that arrived while it ran. Tool
// results, interruption notes, compaction summaries, local commands and
// other meta entries are no prompts; a run the agent did not answer and no
// prompt started, such as a local command's, is no turn. Its steps are the
// tools its assistant entries use, each failed as its result says, and
// their texts that are not the reply.
type claudeTurns struct {
	turn   Turn // the turn being read, its prompts last first; no ID yet before its last user entry
	active bool // the agent wrote in it
	steps  steps
	failed map[string]bool // by tool use, the results the turn's user entries read so far hold
	// What was read since the last user entry: entries of the turn whose
	// user entry comes next.
	reply    claudeReply
	prompts  []Prompt
	answered bool
	since    []claudeStep // last first, at most maxSteps of the reply's texts and maxSteps others
	held     [2]int       // since's others, and its texts the reply took
	over     [2]int       // the same, read since and beyond what since holds
}

// claudeStep is a step read since the last user entry; a text the reply
// took is the turn's reply rather than a step when that entry is its turn's
// last.
type claudeStep struct {
	Step
	reply bool
}

// pending keeps a step read since the last user entry: one beyond what a
// turn keeps is counted only, and a text the reply took apart from the
// others, which are steps whatever that entry is.
func (c *claudeTurns) pending(s claudeStep) {
	i := 0
	if s.reply {
		i = 1
	}
	if c.held[i] == maxSteps {
		c.over[i]++
		return
	}
	c.since = append(c.since, s)
	c.held[i]++
}

func (c *claudeTurns) line(b []byte) (Turn, bool) {
	var e claudeEntry
	if json.Unmarshal(b, &e) != nil || e.IsSidechain {
		return Turn{}, false
	}
	switch {
	case e.Type == "attachment" && e.Attachment.Type == "queued_command":
		c.prompts = append(c.prompts, e.Attachment.Origin.prompt(words(e.Attachment.Prompt)))
		return Turn{}, false
	case e.Type == "assistant":
		c.answered = true
		blocks, ok := e.blocks()
		if !ok {
			return Turn{}, false
		}
		reply := c.reply.assistant(e.Message.ID, blocks)
		if c.steps.on {
			c.assistant(blocks, reply)
		}
		return Turn{}, false
	case e.Type != "user" || e.PromptID == "" || (e.IsMeta && e.Origin.Kind != "peer"):
		return Turn{}, false
	}
	// A user entry: what was read since belongs to its turn, and is that
	// turn's reply when the entry is the turn's last.
	var done Turn
	ended := false
	last := c.turn.ID != e.PromptID
	switch c.turn.ID {
	case e.PromptID:
		c.active = c.active || c.answered
	case "":
		c.turn, c.active = Turn{ID: e.PromptID, Reply: c.reply.words()}, c.answered
	default:
		done, ended = c.finish()
		c.turn, c.active = Turn{ID: e.PromptID, Reply: c.reply.words()}, c.answered
	}
	c.turn.Prompts = append(c.turn.Prompts, c.prompts...)
	if e.IsMeta || e.Origin.Kind != "" {
		c.turn.Prompts = append(c.turn.Prompts, e.Origin.prompt(words(e.Message.Content)))
	}
	for _, s := range c.since {
		if !s.reply || !last {
			c.steps.add(s.Step)
		}
	}
	c.steps.earlier += c.over[0]
	if !last {
		c.steps.earlier += c.over[1]
	}
	if c.steps.on {
		c.results(e)
	}
	c.reply, c.prompts, c.answered, c.since, c.held, c.over = claudeReply{}, nil, false, nil, [2]int{}, [2]int{}
	return done, ended
}

// assistant takes the steps of an assistant entry's blocks, last first: its
// tools' uses, and its texts, which the reply took or not.
func (c *claudeTurns) assistant(blocks []claudeBlock, reply bool) {
	for _, b := range slices.Backward(blocks) {
		switch {
		case b.Type == "text" && b.Text != "":
			c.pending(claudeStep{message(b.Text), reply})
		case b.Type == "tool_use":
			s := call(b.Name, b.Input)
			failed, done := c.failed[b.ID]
			delete(c.failed, b.ID)
			s.Failed, s.Open = failed, !done
			c.pending(claudeStep{Step: s})
		}
	}
}

// results keeps whether each tool result of a user entry reports an error,
// for the tool's use, which comes before it.
func (c *claudeTurns) results(e claudeEntry) {
	blocks, _ := e.blocks()
	for _, b := range blocks {
		if b.Type == "tool_result" {
			if c.failed == nil {
				c.failed = map[string]bool{}
			}
			c.failed[b.ToolUseID] = b.IsError
		}
	}
}

// end gives the turn being read when the transcript holds no earlier line.
func (c *claudeTurns) end() (Turn, bool) { return c.finish() }

// finish gives the turn read, unless it is no turn.
func (c *claudeTurns) finish() (Turn, bool) {
	t := c.turn
	c.steps.into(&t)
	c.failed = nil
	if t.ID == "" || (len(t.Prompts) == 0 && !c.active) {
		return Turn{}, false
	}
	t.Prompts = reversed(t.Prompts)
	return t, true
}

// claudeReply takes assistant entries, last first, and keeps the text of the
// last message with any, whose blocks share its id.
type claudeReply struct {
	have  bool     // the reply's message is found
	msg   string   // its id
	text  []string // its text blocks, last first
	ended bool     // an earlier message came after it
}

// assistant takes the blocks of an assistant entry of message id, and says
// whether the reply took their text.
func (c *claudeReply) assistant(id string, blocks []claudeBlock) bool {
	var texts []string
	for _, b := range slices.Backward(blocks) {
		if b.Type == "text" && b.Text != "" {
			texts = append(texts, b.Text)
		}
	}
	switch {
	case c.ended:
	case !c.have:
		if len(texts) > 0 {
			c.have, c.msg, c.text = true, id, texts
			return true
		}
	case id == c.msg && c.msg != "":
		c.text = append(c.text, texts...)
		return true
	default:
		c.ended = true
	}
	return false
}

// words is the reply's text, its blocks in the order they were written.
func (c *claudeReply) words() string {
	parts := make([]string, 0, len(c.text))
	for i := len(c.text) - 1; i >= 0; i-- {
		parts = append(parts, c.text[i])
	}
	return strings.Join(parts, "\n\n")
}

// prompt is a prompt from this origin. A peer's message names its sender,
// and tmag names itself for the person.
func (o claudeOrigin) prompt(text string) Prompt {
	if o.Body != "" {
		text = o.Body
	}
	p := Prompt{Text: text}
	switch o.Kind {
	case "", "human":
	case "peer":
		if o.Name != "tmag" {
			p.From = "peer"
		}
	case "task-notification":
		p.From = "task"
		if summary := tagged(text, "summary"); summary != "" {
			p.Text = summary
		}
	default:
		p.From = o.Kind
	}
	return p
}

// tagged is the text of the first <tag> element in s, if any.
func tagged(s, tag string) string {
	_, rest, ok := strings.Cut(s, "<"+tag+">")
	if !ok {
		return ""
	}
	text, _, ok := strings.Cut(rest, "</"+tag+">")
	if !ok {
		return ""
	}
	return strings.TrimSpace(text)
}
