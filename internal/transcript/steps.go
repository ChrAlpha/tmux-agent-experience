package transcript

import (
	"encoding/json"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Step is something a turn did on its way to its reply: a message the agent
// wrote meanwhile, or a tool it called.
type Step struct {
	// Kind is message, command (a shell command), edit (a change to files)
	// or tool (any other call).
	Kind string `json:"kind"`
	// Tool is the tool called, as the agent names it.
	Tool string `json:"tool,omitempty"`
	// Subject is what the call works on, as one line: the command it runs,
	// the files it changes, or the path, pattern, address or query it was
	// given; "" when tmag tells none.
	Subject string `json:"subject,omitempty"`
	// Text is the message's.
	Text string `json:"text,omitempty"`
	// Failed says the call's result reports an error.
	Failed bool `json:"failed,omitempty"`
	// Open says the transcript holds no result of the call: it runs, or its
	// turn stopped before it ended.
	Open bool `json:"open,omitempty"`
}

// Kinds of steps.
const (
	StepMessage = "message"
	StepCommand = "command"
	StepEdit    = "edit"
	StepTool    = "tool"
)

// Bounds of a turn's steps: the last maxSteps of them, a tool's name cut to
// maxTool bytes, a subject to one line of maxSubject, a message to
// maxStepText.
const (
	maxSteps    = 50
	maxTool     = 128
	maxSubject  = 256
	maxStepText = 4 << 10
)

// steps gathers a turn's steps as its lines are read, last first: the last
// maxSteps of them, and how many came before.
type steps struct {
	on      bool // the read asked for steps
	list    []Step
	earlier int
}

func (s *steps) add(st Step) {
	switch {
	case !s.on:
	case len(s.list) == maxSteps:
		s.earlier++
	default:
		s.list = append(s.list, st)
	}
}

// into gives t the steps gathered, in the order they came, and starts over.
func (s *steps) into(t *Turn) {
	if s.on {
		t.Steps, t.Earlier = slices.Clone(s.list), s.earlier
		slices.Reverse(t.Steps)
	}
	*s = steps{on: s.on}
}

// message is a step of a message's text, cut.
func message(text string) Step {
	return Step{Kind: StepMessage, Text: cutTo(text, maxStepText)}
}

// call is a step of a call of the named tool with these arguments.
func call(tool string, args json.RawMessage) Step {
	return Step{Kind: kindOf(tool), Tool: cutTo(tool, maxTool), Subject: subject(args)}
}

// kindOf is the kind of step a call of the named tool is, in the names
// Claude Code, Pi and oh-my-pi give their tools.
func kindOf(tool string) string {
	switch tool {
	case "Bash", "bash":
		return StepCommand
	case "Edit", "MultiEdit", "Write", "NotebookEdit", "edit", "write":
		return StepEdit
	}
	return StepTool
}

// subjectKeys are the arguments that say what a call works on, in the order
// tmag looks for one.
var subjectKeys = []string{"command", "file_path", "notebook_path", "pattern", "path", "url", "query", "description", "skill"}

// subject is what a call's arguments say it works on: the first string of
// those subjectKeys names, as one line.
func subject(args json.RawMessage) string {
	var m map[string]json.RawMessage
	if json.Unmarshal(args, &m) != nil {
		return ""
	}
	for _, k := range subjectKeys {
		var s string
		if json.Unmarshal(m[k], &s) == nil && strings.TrimSpace(s) != "" {
			return line(s)
		}
	}
	return ""
}

// line is the first line of s that holds anything, within maxSubject bytes,
// with "…" when s holds more. Any character that ends a line ends it, and
// any other control character, which a terminal would take for a command,
// is a space.
func line(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexFunc(s, breaks); i >= 0 {
		s = strings.TrimSpace(s[:i]) + " …"
	}
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
	return cutTo(s, maxSubject)
}

// breaks reports whether r ends a line: a line feed, a carriage return, a
// vertical tab, a form feed, a next line, or a line or paragraph separator.
func breaks(r rune) bool {
	switch r {
	case '\n', '\r', '\v', '\f', '\u0085', '\u2028', '\u2029':
		return true
	}
	return false
}

// cutTo ends s within most bytes, at a character's boundary.
func cutTo(s string, most int) string {
	if len(s) <= most {
		return s
	}
	const more = "…"
	end := most - len(more)
	for end > 0 && !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end] + more
}
