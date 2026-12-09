package transcript

import (
	"encoding/json"
	"slices"
	"strings"
	"time"
)

// claudeEntry is a line of Claude Code's JSONL transcript. Each content block
// of an assistant message is a line of its own, with the message's id, model
// and stop reason; every user entry, prompt or tool result, names the prompt
// whose turn it belongs to.
type claudeEntry struct {
	Type        string       `json:"type"`
	Timestamp   string       `json:"timestamp"`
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
		ID         string          `json:"id"`
		Model      string          `json:"model"`
		StopReason string          `json:"stop_reason"`
		Content    json.RawMessage `json:"content"`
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

// claudeTurns reads Claude Code's JSONL transcript. A turn is the run of
// user entries that name the same prompt, as the hooks name it, whatever
// they hold, with the assistant entries after each, those of subagents
// (sidechains) aside. Its reply is the text of its last assistant message,
// once that message ends the turn (claudeMessage), and its updates are the
// text of each of its other messages. Its prompts are its user entries with
// an origin, a peer's message (a meta entry), and the queued_command
// attachments of prompts that arrived while it ran. Tool results,
// interruption notes, compaction summaries, local commands, scheduled tasks'
// prompts and other meta entries are no prompts; a run the agent did not
// answer and no prompt started, such as a local command's, is no turn. It
// lasts from its first user entry to its last user or assistant entry.
type claudeTurns struct {
	turn Turn           // the turn being read, its prompts last first; no ID yet before its last user entry
	msgs claudeMessages // its messages
	// What was read since the last user entry: entries of the turn whose
	// user entry comes next, and the time of the last of them.
	since   claudeMessages
	prompts []Prompt
	latest  time.Time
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
		at := when(e.Timestamp)
		c.since.add(e, at)
		if c.latest.IsZero() {
			c.latest = at
		}
		return Turn{}, false
	case e.Type != "user" || e.PromptID == "":
		return Turn{}, false
	}
	// A user entry: what was read since belongs to its turn, which then
	// starts here as far as it is read.
	at := when(e.Timestamp)
	var done Turn
	ended := false
	if c.turn.ID != e.PromptID {
		done, ended = c.finish()
		c.turn, c.msgs = Turn{ID: e.PromptID, Until: at}, claudeMessages{}
		if !c.latest.IsZero() {
			c.turn.Until = c.latest
		}
	}
	c.msgs.merge(c.since)
	c.turn.Since = at
	c.turn.Prompts = append(c.turn.Prompts, c.prompts...)
	if e.Origin.Kind == "peer" || (!e.IsMeta && e.Origin.Kind != "") {
		c.turn.Prompts = append(c.turn.Prompts, e.Origin.prompt(words(e.Message.Content)))
	}
	c.since, c.prompts, c.latest = claudeMessages{}, nil, time.Time{}
	return done, ended
}

// end gives the turn being read when the transcript holds no earlier line.
func (c *claudeTurns) end() (Turn, bool) { return c.finish() }

// finish gives the turn read, unless it is no turn: its last message gives
// the reply, when it ends the turn with one, and its others the updates.
func (c *claudeTurns) finish() (Turn, bool) {
	t, msgs := c.turn, c.msgs.list
	if t.ID == "" || (len(t.Prompts) == 0 && len(msgs) == 0) {
		return Turn{}, false
	}
	t.Prompts = reversed(t.Prompts)
	if len(msgs) > 0 {
		if t.Reply = msgs[0].reply(); t.Reply != "" {
			msgs = msgs[1:]
		}
	}
	for _, m := range slices.Backward(msgs) {
		if text := m.words(); text != "" && m.model != "<synthetic>" {
			t.Updates = append(t.Updates, Update{Text: text, At: m.at})
		}
	}
	return t, true
}

// claudeMessages are assistant messages read, last first, each whole: the
// lines that share a message's id are its blocks, though a tool's result may
// come between them.
type claudeMessages struct {
	list []claudeMessage
	ids  map[string]int // where list holds each message of an id
}

// claudeMessage is an assistant message as far as tmag reads it.
type claudeMessage struct {
	id    string
	model string    // the model that wrote it
	stop  string    // why it stopped
	text  []string  // its text blocks, last first
	at    time.Time // when it wrote its first text
}

// add takes an assistant entry, read at, into its message.
func (ms *claudeMessages) add(e claudeEntry, at time.Time) {
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(e.Message.Content, &blocks) != nil {
		return
	}
	m := claudeMessage{id: e.Message.ID, model: e.Message.Model, stop: e.Message.StopReason}
	for _, b := range slices.Backward(blocks) {
		if b.Type == "text" && b.Text != "" {
			m.text, m.at = append(m.text, b.Text), at
		}
	}
	ms.put(m)
}

// merge takes messages read before those ms holds.
func (ms *claudeMessages) merge(earlier claudeMessages) {
	for _, m := range earlier.list {
		ms.put(m)
	}
}

// put takes a message read before those ms holds: the blocks of one it
// holds join it.
func (ms *claudeMessages) put(m claudeMessage) {
	if i, ok := ms.ids[m.id]; ok {
		if held := &ms.list[i]; len(m.text) > 0 {
			held.text, held.at = append(held.text, m.text...), m.at
		}
		return
	}
	if m.id != "" {
		if ms.ids == nil {
			ms.ids = map[string]int{}
		}
		ms.ids[m.id] = len(ms.list)
	}
	ms.list = append(ms.list, m)
}

// words is the message's text, its blocks in the order they were written.
func (m claudeMessage) words() string {
	parts := slices.Clone(m.text)
	slices.Reverse(parts)
	return strings.Join(parts, "\n\n")
}

// reply is the message's text when the model ended its turn with it: it
// stopped of its own accord, not to call a tool, whose result the turn goes
// on with, and was not cut off before it said why it stopped. A message
// Claude Code wrote itself (<synthetic>), such as an API error, a usage
// limit or what an interrupt cut short, ends the turn with no reply and is
// no update; a failure's reason is the hooks' to report.
func (m claudeMessage) reply() string {
	if m.model == "<synthetic>" || m.stop == "" || m.stop == "tool_use" {
		return ""
	}
	return m.words()
}

// prompt is a prompt from this origin. A peer's message names its sender,
// and tmag names itself for the person.
func (o claudeOrigin) prompt(text string) Prompt {
	if o.Body != "" {
		text = o.Body
	} else {
		text = unpasted(text)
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

// unpasted is a prompt as it was given, each paste where it stood. Claude
// Code writes a paste it folded in its prompt box, one of more than 800
// characters or 2 line breaks, as "\n\n<pasted_content id=\"ID\">\n" PASTE
// "\n</pasted_content id=\"ID\">\n", ID four hex digits, and reads it back
// as unpasted does (2.1.337).
func unpasted(s string) string {
	const opens, closes = `<pasted_content id="`, `</pasted_content id="`
	var b strings.Builder
	from, next := 0, 0 // the text not yet written, and where the next tag may start
	for {
		i := strings.Index(s[next:], opens)
		if i < 0 {
			break
		}
		at := next + i + len(opens)
		id := s[at:min(at+4, len(s))]
		if !pasteID(id) || !strings.HasPrefix(s[at+4:], "\">\n") {
			next = at
			continue
		}
		body := at + len(id) + 3
		end := strings.Index(s[body-1:], "\n"+closes+id+`">`)
		if end < 0 {
			break
		}
		end += body - 1
		start := next + i
		for n := 0; n < 2 && start > from && s[start-1] == '\n'; n++ {
			start--
		}
		b.WriteString(s[from:start])
		b.WriteString(s[body:max(body, end)])
		from = end + 1 + len(closes) + len(id) + 2
		for n := 0; n < 2 && from < len(s) && s[from] == '\n'; n++ {
			from++
		}
		next = from
	}
	if from == 0 {
		return s
	}
	b.WriteString(s[from:])
	return b.String()
}

func pasteID(id string) bool {
	if len(id) != 4 {
		return false
	}
	for _, c := range id {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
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
