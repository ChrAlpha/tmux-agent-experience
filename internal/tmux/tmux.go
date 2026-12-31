// Package tmux wraps the tmux CLI for one server socket at a time.
package tmux

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/helper"
)

// callTimeout bounds a single tmux invocation; callers add overall deadlines.
const callTimeout = 2 * time.Second

// Server addresses one tmux server by its canonical socket path.
type Server struct {
	Socket string
}

// Pane is one row of list-panes with the tmag user options attached.
type Pane struct {
	Server  string
	ID      string
	PID     int
	Command string
	Path    string
	Session string
	Window  int
	Index   int
	Title   string
	// WindowName is the name of the pane's window, as tmux shows it.
	WindowName string
	// TTY is the pane's terminal device.
	TTY string
	// Dead is true when the pane's program has ended and tmux keeps the
	// pane, as its remain-on-exit option has it do; DeadStatus is the status
	// the program exited with, as tmux gives it: "" until it has one, and
	// for a program a signal ended.
	Dead       bool
	DeadStatus string
	// Watched is true when an attached session shows this pane as its active pane.
	Watched bool
	Options map[string]string
}

// Target is the human session:window.pane address.
func (p Pane) Target() string {
	return fmt.Sprintf("%s:%d.%d", p.Session, p.Window, p.Index)
}

// OptionPrefix scopes every pane option owned by tmag.
const OptionPrefix = "@tmag_"

// OptionKeys lists every pane option tmag reads or writes, without the
// prefix: the attachment (agent, session, pid, start, evidence) and the
// display projection (state, kind, since, cmd).
var OptionKeys = []string{"agent", "session", "pid", "start", "evidence", "state", "kind", "since", "cmd", "title"}

// sep separates the fields of a pane line. It must be a byte every tmux
// prints as is: tmux 3.4 writes other control characters in -F output as
// octal escapes without escaping backslashes, which no parser could undo,
// but leaves tabs alone. clean() removes it from every free-text field.
const sep = "\t"

// clean strips C0 controls and DEL from a free-text format value, so text set
// by programs in a pane (paths, titles, names) can never inject the field
// separator or a newline. The regex is written with literal bytes because a
// POSIX class such as [[:cntrl:]] would be split at its colons by tmux.
func clean(name string) string {
	return "#{s/[\x01-\x1f\x7f]//:" + name + "}"
}

// PaneFormat prints a pane as a line ParsePane reads: its identity, its
// display, whether its program ended, every tmag pane option and its title,
// free text cleaned.
var PaneFormat = func() string {
	fields := []string{
		"#{pane_id}", "#{pane_pid}", clean("pane_current_command"), clean("pane_current_path"),
		clean("session_name"), "#{window_index}", "#{pane_index}", "#{pane_tty}",
		"#{&&:#{session_attached},#{&&:#{window_active},#{pane_active}}}", clean("window_name"),
		"#{pane_dead}", "#{pane_dead_status}",
	}
	for _, k := range OptionKeys {
		fields = append(fields, clean(OptionPrefix+k))
	}
	fields = append(fields, clean("pane_title"))
	return strings.Join(fields, sep)
}()

var paneIDRE = regexp.MustCompile(`^%\d+$`)

// literalArgs are args as tmux takes them from its command line, where an
// argument that ends in ";" ends a command: one that only ends in it, as a
// path or a name may, keeps it as "\;", and ";" alone still separates
// commands.
func literalArgs(args []string) []string {
	out := make([]string, len(args))
	for i, a := range args {
		if a != ";" && strings.HasSuffix(a, ";") {
			a = a[:len(a)-1] + `\;`
		}
		out[i] = a
	}
	return out
}

// Run executes a tmux command against the server.
func (s Server) Run(ctx context.Context, args ...string) ([]byte, error) {
	return s.RunInput(ctx, nil, args...)
}

// RunInput executes a tmux command with stdin.
func (s Server) RunInput(ctx context.Context, stdin []byte, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	// -u: without a UTF-8 locale (hooks often run without one) tmux would
	// replace the field separator and any non-ASCII text with '_'.
	cmd := helper.Command(ctx, "tmux", append([]string{"-u", "-S", s.Socket}, literalArgs(args)...)...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
			return out, err
		}
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return out, fmt.Errorf("tmux %s: %s", strings.Join(args, " "), msg)
	}
	return out, nil
}

// Listening reports whether a server may still listen on the socket: false
// only when connecting is refused or the socket is gone, as after its server
// exited.
func (s Server) Listening(ctx context.Context) bool {
	c, err := (&net.Dialer{}).DialContext(ctx, "unix", s.Socket)
	if err == nil {
		_ = c.Close()
		return true
	}
	return !errors.Is(err, syscall.ECONNREFUSED) && !errors.Is(err, fs.ErrNotExist)
}

// Panes lists every pane on the server.
func (s Server) Panes(ctx context.Context) ([]Pane, error) {
	out, err := s.Run(ctx, "list-panes", "-a", "-F", PaneFormat)
	if err != nil {
		return nil, err
	}
	var panes []Pane
	for _, line := range strings.Split(strings.TrimRight(string(out), "\n"), "\n") {
		if p, ok := s.ParsePane(line); ok {
			panes = append(panes, p)
		}
	}
	return panes, nil
}

// PaneID resolves a target-pane the way tmux's own commands do (a session,
// session:window.pane, a window name, {last}, {marked}, ...) and returns the
// pane's id. display-message alone would name the current pane for a target
// it cannot find, so capture-pane resolves it first, strictly: with -P it
// captures only an unfinished escape sequence, usually nothing, and no line
// of the pane.
func (s Server) PaneID(ctx context.Context, target string) (string, error) {
	out, err := s.Run(ctx, "capture-pane", "-p", "-P", "-t", target, ";", "display-message", "-p", "-t", target, "#{pane_id}")
	if err != nil {
		return "", err
	}
	lines := strings.Split(strings.TrimRight(string(out), "\n"), "\n")
	id := lines[len(lines)-1]
	if !paneIDRE.MatchString(id) {
		return "", fmt.Errorf("target %s: unexpected tmux output", target)
	}
	return id, nil
}

// WindowsNamed counts the windows of session (a target such as =work:)
// whose name is name; with no session, of the current session as tmux takes
// it for the caller. tmux
// compares the names itself: a name may hold any character, a newline too.
func (s Server) WindowsNamed(ctx context.Context, session, name string) (int, error) {
	args := []string{"display-message", "-p"}
	if session != "" {
		args = append(args, "-t", session)
	}
	out, err := s.Run(ctx, append(args, "#{W:"+windowNamed(name, "x")+"}")...)
	if err != nil {
		return 0, err
	}
	return strings.Count(string(out), "x"), nil
}

// windowNamed is a format that is mark for a window whose name is name, and
// empty for any other: name is a literal, whatever characters it holds.
func windowNamed(name, mark string) string {
	literal := strings.NewReplacer("#", "##", ",", "#,", "}", "#}").Replace(name)
	return "#{?#{==:#{window_name}," + literal + "}," + mark + ",}"
}

// Pane reads one pane afresh.
func (s Server) Pane(ctx context.Context, id string) (Pane, error) {
	out, err := s.Run(ctx, "display-message", "-p", "-t", id, PaneFormat)
	if err != nil {
		return Pane{}, err
	}
	p, ok := s.ParsePane(strings.TrimRight(string(out), "\n"))
	if !ok || p.ID != id {
		return Pane{}, fmt.Errorf("pane %s: unexpected tmux output", id)
	}
	return p, nil
}

// ParsePane reads a line PaneFormat printed for a pane of s.
func (s Server) ParsePane(line string) (Pane, bool) {
	const fixed = 12
	f := strings.Split(line, sep)
	if len(f) != fixed+len(OptionKeys)+1 || !paneIDRE.MatchString(f[0]) {
		return Pane{}, false
	}
	pid, _ := strconv.Atoi(f[1])
	win, _ := strconv.Atoi(f[5])
	idx, _ := strconv.Atoi(f[6])
	p := Pane{
		Server: s.Socket, ID: f[0], PID: pid, Command: f[2], Path: f[3],
		Session: f[4], Window: win, Index: idx, TTY: f[7], Watched: f[8] == "1", WindowName: f[9],
		Dead: f[10] == "1", DeadStatus: f[11], Title: f[len(f)-1], Options: map[string]string{},
	}
	for i, k := range OptionKeys {
		if v := f[fixed+i]; v != "" {
			p.Options[k] = v
		}
	}
	return p, true
}

// SetPaneOptions sets and unsets tmag pane options in a single tmux invocation.
func (s Server) SetPaneOptions(ctx context.Context, pane string, set map[string]string, unset []string) error {
	var args []string
	add := func(cmd ...string) {
		if len(args) > 0 {
			args = append(args, ";")
		}
		args = append(args, cmd...)
	}
	keys := make([]string, 0, len(set))
	for k := range set {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		add("set-option", "-p", "-t", pane, OptionPrefix+k, set[k])
	}
	for _, k := range unset {
		add("set-option", "-p", "-u", "-t", pane, OptionPrefix+k)
	}
	if len(args) == 0 {
		return nil
	}
	_, err := s.Run(ctx, args...)
	return err
}

// ClearPaneOptions removes every tmag option from the pane.
func (s Server) ClearPaneOptions(ctx context.Context, pane string) error {
	return s.SetPaneOptions(ctx, pane, nil, OptionKeys)
}

// Capture returns the last n lines of the pane, joining wrapped lines.
func (s Server) Capture(ctx context.Context, pane string, lines int) (string, error) {
	out, err := s.Run(ctx, "capture-pane", "-p", "-J", "-t", pane, "-S", strconv.Itoa(-lines))
	if err != nil {
		return "", err
	}
	return strings.TrimRight(string(out), "\n") + "\n", nil
}

// Submit types text into the pane as a bracketed paste and presses Enter.
// Control characters are removed first (see SanitizePrompt), so the text can
// neither end the paste early nor press keys of its own.
func (s Server) Submit(ctx context.Context, pane, text string) error {
	buf := fmt.Sprintf("tmag-%d-%d", os.Getpid(), time.Now().UnixNano())
	_, err := s.RunInput(ctx, []byte(SanitizePrompt(text)), "load-buffer", "-b", buf, "-")
	if err == nil {
		_, err = s.Run(ctx, "paste-buffer", "-p", "-d", "-b", buf, "-t", pane, ";", "send-keys", "-t", pane, "Enter")
	}
	if err != nil {
		// A buffer the paste did not take would keep the prompt in the
		// person's server; it goes within a budget of its own.
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
		defer cancel()
		_, _ = s.Run(cleanup, "delete-buffer", "-b", buf)
	}
	return err
}

// Quote quotes s for the shell tmux runs a window's command with.
func Quote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// ErrNameTaken reports a window name another window of the session has.
var ErrNameTaken = errors.New("a window of the session has that name")

// NewWindow opens a window after the one pane p is in, in p's session,
// running command in dir with the server's shell, and returns its pane's id.
// A name, if given, names the window; otherwise tmux names it after what it
// runs. tmux opens a named window only while no window of the session has
// the name, deciding both in one command, so two windows of one session are
// never opened under one name at once: ErrNameTaken reports a taken name.
// The window stays in the background, where the person finds it.
func (s Server) NewWindow(ctx context.Context, p Pane, dir, name, command string) (string, error) {
	window := fmt.Sprintf("=%s:%d", p.Session, p.Window) // = matches the session's name exactly
	// tmux expands a start directory as a format: a literal #{…} or #S in a
	// path would name another directory.
	literal := strings.ReplaceAll(dir, "#", "##")
	args := []string{"new-window", "-a", "-d", "-t", window, "-c", literal, "-P", "-F", "#{pane_id}"}
	if name == "" {
		args = append(args, command)
	} else {
		quoted := make([]string, 0, len(args)+3)
		for _, a := range append(args, "-n", name, command) {
			quoted = append(quoted, Quote(a))
		}
		free := "#{==:#{W:" + windowNamed(name, "x") + "},}"
		args = []string{"if-shell", "-F", "-t", window, free, strings.Join(quoted, " "), "display-message -p " + nameTaken}
	}
	out, err := s.Run(ctx, args...)
	if err != nil {
		return "", err
	}
	id := strings.TrimSpace(string(out))
	if id == nameTaken {
		return "", ErrNameTaken
	}
	if !paneIDRE.MatchString(id) {
		return "", fmt.Errorf("new window: unexpected tmux output %q", id)
	}
	return id, nil
}

// nameTaken is what a guarded NewWindow prints when the name is taken.
const nameTaken = "tmag-name-taken"

// Shot is what a pane shows at one moment: its last lines as text, the same
// lines with tmux's escapes for their colours and attributes, where the
// cursor is, the pane's size, and a digest of their still parts, so a menu
// whose selection moved, or a pane resized, reads, and shows, as another
// screen; and, beside them, the pane's title and directory, which the
// digest leaves out: a title an agent animates is no other screen.
type Shot struct {
	Text   string
	Ansi   string
	Cursor string
	// Width and Height are the pane's size in cells.
	Width, Height int
	Digest        string
	// Title and Path are the pane's title and current directory, control
	// characters removed.
	Title, Path string
}

// Shot captures the pane's last lines, its cursor, its size, its title and
// its directory in one tmux command. For the digest alone, screen can
// take the animation out of the pane's lines.
func (s Server) Shot(ctx context.Context, pane string, lines int, screen func(string) string) (Shot, error) {
	out, err := s.Run(ctx, "capture-pane", "-p", "-e", "-J", "-t", pane, "-S", strconv.Itoa(-lines),
		";", "display-message", "-p", "-t", pane, "#{cursor_x},#{cursor_y} #{pane_width},#{pane_height} #{cursor_flag}",
		";", "display-message", "-p", "-t", pane, clean("pane_current_path")+sep+clean("pane_title"))
	if err != nil {
		return Shot{}, err
	}
	return shot(string(out), screen), nil
}

// shot reads capture-pane -e's output followed by the line of the cursor and
// the pane's size, and the line of its directory and title.
func shot(out string, screen func(string) string) Shot {
	out, about := strings.TrimRight(out, "\n"), ""
	if i := strings.LastIndexByte(out, '\n'); i >= 0 {
		out, about = out[:i+1], out[i+1:]
	}
	path, title, _ := strings.Cut(about, sep)
	ansi, last := strings.TrimRight(out, "\n"), ""
	if i := strings.LastIndexByte(ansi, '\n'); i >= 0 {
		ansi, last = ansi[:i], ansi[i+1:]
	} else {
		ansi, last = "", ansi
	}
	cursor, size, _ := strings.Cut(last, " ")
	size, visible, _ := strings.Cut(size, " ")
	width, height, _ := strings.Cut(size, ",")
	w, _ := strconv.Atoi(width)
	h, _ := strconv.Atoi(height)
	if screen != nil {
		if still := screen(ansi); still != ansi {
			// A hidden cursor follows the last cell the animation drew.
			pos := cursor
			if visible == "0" {
				pos = "hidden"
			}
			out = still + "\n" + pos + " " + size + "\n"
		}
	}
	sum := sha256.Sum256([]byte(out))
	ansi = strings.TrimRight(ansi, "\n") + "\n"
	return Shot{Text: escapes.ReplaceAllString(ansi, ""), Ansi: ansi, Digest: hex.EncodeToString(sum[:]),
		Cursor: cursor, Width: w, Height: h, Title: title, Path: path}
}

// escapes matches the escape sequences capture-pane -e writes: SGR and
// other CSI sequences, and OSC sequences such as hyperlinks.
var escapes = regexp.MustCompile("\x1b\\[[0-9;:?<=>]*[ -/]*[@-~]|\x1b\\][^\x07\x1b]*(\x07|\x1b\\\\)")

// Load puts text, its control characters removed (see SanitizePrompt), in
// a tmux buffer of its own and returns the buffer's name, for Type to paste.
func (s Server) Load(ctx context.Context, text string) (string, error) {
	buf := fmt.Sprintf("tmag-%d-%d", os.Getpid(), time.Now().UnixNano())
	if _, err := s.RunInput(ctx, []byte(SanitizePrompt(text)), "load-buffer", "-b", buf, "-"); err != nil {
		s.Discard(ctx, buf)
		return "", err
	}
	return buf, nil
}

// Discard deletes a buffer Load filled that was not pasted, within a budget
// of its own: a buffer left behind would keep the text in the server.
func (s Server) Discard(ctx context.Context, buf string) {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
	defer cancel()
	_, _ = s.Run(cleanup, "delete-buffer", "-b", buf)
}

// Type pastes buffer buf, bracketed, without Enter and deleting it, then
// presses keys in one tmux command; buf "" pastes nothing. A key of one byte
// is that byte, a longer one a key by tmux's name.
func (s Server) Type(ctx context.Context, pane, buf string, keys []string) error {
	args := typeArgs(pane, buf, keys)
	if args == nil {
		return nil
	}
	_, err := s.Run(ctx, args...)
	return err
}

// typeArgs is Type's tmux command. A byte goes by its hex code (send-keys
// -H), so that ";" never ends a command and "-" is never an option; a run of
// bytes, or of names, goes in one send-keys.
func typeArgs(pane, buf string, keys []string) []string {
	var args []string
	if buf != "" {
		args = append(args, "paste-buffer", "-p", "-d", "-b", buf, "-t", pane)
	}
	for len(keys) > 0 {
		raw := len(keys[0]) == 1
		n := 1
		for n < len(keys) && (len(keys[n]) == 1) == raw {
			n++
		}
		if args != nil {
			args = append(args, ";")
		}
		args = append(args, "send-keys", "-t", pane)
		if raw {
			args = append(args, "-H")
			for _, k := range keys[:n] {
				args = append(args, hex.EncodeToString([]byte(k)))
			}
		} else {
			args = append(append(args, "--"), keys[:n]...)
		}
		keys = keys[n:]
	}
	return args
}

// Interrupt presses Escape in the pane, the key every agent tmag knows stops
// a running turn with.
func (s Server) Interrupt(ctx context.Context, pane string) error {
	_, err := s.Run(ctx, "send-keys", "-t", pane, "Escape")
	return err
}

// SanitizePrompt normalises line endings to \n and drops every other C0 and C1
// control character and DEL, keeping tabs.
func SanitizePrompt(text string) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	return strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\t':
			return r
		case r == '\r':
			return '\n'
		case r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f):
			return -1
		}
		return r
	}, text)
}

// Option returns a global option's value, "" when it is unset, and the
// command's, cancellation's or decoding's error. It performs no value
// expansion.
func (s Server) Option(ctx context.Context, name string) (string, error) {
	values, err := s.Options(ctx, name)
	if err != nil {
		return "", err
	}
	return values[name], nil
}

// LastClient is the name of the client attached to the server that was
// used last, or false when no client is attached.
func (s Server) LastClient(ctx context.Context) (string, bool, error) {
	out, err := s.Run(ctx, "list-clients", "-F", "#{client_activity}\t#{client_name}")
	if err != nil {
		return "", false, err
	}
	name, last := "", int64(-1)
	for line := range strings.Lines(string(out)) {
		at, client, ok := strings.Cut(strings.TrimSuffix(line, "\n"), "\t")
		n, err := strconv.ParseInt(at, 10, 64)
		if ok && err == nil && client != "" && n > last {
			name, last = client, n
		}
	}
	return name, name != "", nil
}

// SwitchTo shows pane on client: its session, its window, and the pane in
// it.
func (s Server) SwitchTo(ctx context.Context, client, pane string) error {
	_, err := s.Run(ctx, "switch-client", "-c", client, "-t", pane, ";", "select-window", "-t", pane, ";", "select-pane", "-t", pane)
	return err
}

// Options reads several global options in one tmux invocation.
// An unset option is absent, and values are not expanded. It performs no
// command or environment expansion, and preserves cancellation and decoding
// errors.
func (s Server) Options(ctx context.Context, names ...string) (map[string]string, error) {
	out, err := s.Run(ctx, OptionCommands(names...)...)
	if err != nil {
		return nil, err
	}
	return ParseOptions(out, names...)
}

// optionProbe follows the options an invocation reads. tmux's quoted
// representation keeps literal backslashes and control characters apart;
// tmux 3.4 additionally escapes dollar variables when printing, and the
// probe shows whether it did.
const optionProbe = "$TMAG_OPTION_PRINT"

// OptionCommands are the commands that read the named global options, for
// an invocation that runs them among others; ParseOptions decodes what they
// print, and AfterOptions returns what the invocation printed after them.
func OptionCommands(names ...string) []string {
	args := make([]string, 0, 4*len(names)+3)
	for _, name := range names {
		args = append(args, "show-option", "-gq", name, ";")
	}
	return append(args, "display-message", "-p", optionProbe)
}

// AfterOptions returns what an invocation printed after its OptionCommands.
func AfterOptions(out []byte) []byte {
	lines := strings.Split(string(out), "\n")
	for i, line := range lines {
		if strings.TrimSpace(strings.TrimPrefix(line, `\`)) == optionProbe {
			return []byte(strings.Join(lines[i+1:], "\n"))
		}
	}
	return nil
}

// ParseOptions decodes what OptionCommands printed, from a tmux invocation
// that may also have printed other output.
func ParseOptions(out []byte, names ...string) (map[string]string, error) {
	lines := strings.Split(string(out), "\n")
	printed := false
	for _, line := range lines {
		if strings.TrimSpace(line) == `\`+optionProbe {
			printed = true
		}
	}
	values := make(map[string]string, len(names))
	for _, name := range names {
		for _, line := range lines {
			value, ok := strings.CutPrefix(line, name+" ")
			if !ok {
				continue
			}
			if printed {
				value = unescapePrintedDollars(value)
			}
			value, err := unquoteOption(value)
			if err != nil {
				return nil, err
			}
			values[name] = strings.TrimSpace(value)
			break
		}
	}
	return values, nil
}

// unescapePrintedDollars reverses just the extra printing layer of tmux 3.4.
// An intentional backslash before a variable remains in the quoted layer.
func unescapePrintedDollars(s string) string {
	var out strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+2 < len(s) && s[i+1] == '$' {
			c := s[i+2]
			if c == '_' || c == '{' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' {
				continue
			}
		}
		out.WriteByte(s[i])
	}
	return out.String()
}

// unquoteOption reads the quoted C-style representation printed by tmux's
// args_escape. It performs no shell, environment or format expansion.
func unquoteOption(s string) (string, error) {
	if len(s) >= 2 && (s[0] == '\'' || s[0] == '"') && s[len(s)-1] == s[0] {
		s = s[1 : len(s)-1]
	}
	var out strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' {
			out.WriteByte(s[i])
			continue
		}
		i++
		if i == len(s) {
			return "", fmt.Errorf("unfinished tmux option escape")
		}
		if s[i] >= '0' && s[i] <= '7' {
			end := i + 1
			for end < len(s) && end < i+3 && s[end] >= '0' && s[end] <= '7' {
				end++
			}
			n, err := strconv.ParseUint(s[i:end], 8, 8)
			if err != nil {
				return "", err
			}
			out.WriteByte(byte(n))
			i = end - 1
			continue
		}
		if n := strings.IndexByte("nrbavtfs", s[i]); n >= 0 {
			out.WriteByte("\n\r\b\a\v\t\f "[n])
		} else {
			out.WriteByte(s[i])
		}
	}
	return out.String(), nil
}

// Bell rings the pane's terminal bell, which tmux turns into the window's
// alert flag. A single BEL byte is written to the pane's terminal without
// waiting: when the terminal cannot take it at once (output stopped, buffer
// full), the bell is dropped rather than holding up the caller.
func (p Pane) Bell() error {
	if !strings.HasPrefix(p.TTY, "/dev/") {
		return fmt.Errorf("pane %s has no terminal", p.ID)
	}
	// Raw system calls: an *os.File would park on EAGAIN until the terminal
	// drains, which is exactly the wait to avoid.
	fd, err := syscall.Open(p.TTY, syscall.O_WRONLY|syscall.O_NOCTTY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return err
	}
	defer syscall.Close(fd)
	if _, err := syscall.Write(fd, []byte{'\a'}); err != nil {
		return fmt.Errorf("bell %s: %w", p.TTY, err)
	}
	return nil
}

// LastInput is when a client of the server last had input from the person:
// keys or the mouse. It is false when no client is attached.
func (s Server) LastInput(ctx context.Context) (time.Time, bool) {
	out, err := s.Run(ctx, "list-clients", "-F", "#{client_activity}")
	if err != nil {
		return time.Time{}, false
	}
	return ClientActivity(out)
}

// ClientActivity reads the newest client activity time from list-clients
// output.
func ClientActivity(out []byte) (time.Time, bool) {
	var last int64
	for _, f := range strings.Fields(string(out)) {
		if n, err := strconv.ParseInt(f, 10, 64); err == nil && n > last {
			last = n
		}
	}
	if last == 0 {
		return time.Time{}, false
	}
	return time.Unix(last, 0), true
}

// Version reports the server's tmux version string, e.g. "3.3a".
func (s Server) Version(ctx context.Context) (string, error) {
	out, err := s.Run(ctx, "display-message", "-p", "#{version}")
	return strings.TrimSpace(string(out)), err
}

// PID reports the server's process id, in the process table the server
// runs in.
func (s Server) PID(ctx context.Context) (int, error) {
	out, err := s.Run(ctx, "display-message", "-p", "#{pid}")
	if err != nil {
		return 0, err
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || pid <= 0 {
		return 0, fmt.Errorf("tmux server at %s answered pid %q", s.Socket, strings.TrimSpace(string(out)))
	}
	return pid, nil
}

// canonical resolves symlinks in a socket's directory, the way tmux itself
// does, so one server is always spelled the same (macOS: /tmp -> /private/tmp).
func canonical(socket string) string {
	dir, name := filepath.Split(socket)
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		return filepath.Join(real, name)
	}
	return filepath.Clean(socket)
}

// SocketDir is the directory where tmux places sockets for the current user.
func SocketDir() string {
	base := os.Getenv("TMUX_TMPDIR")
	if base == "" {
		base = "/tmp"
	}
	dir := filepath.Join(base, fmt.Sprintf("tmux-%d", os.Getuid()))
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		return real
	}
	return dir
}

// SocketFromEnv extracts the socket path from a $TMUX value ("socket,pid,session").
func SocketFromEnv(tmuxEnv string) string {
	if i := strings.IndexByte(tmuxEnv, ','); i > 0 {
		tmuxEnv = tmuxEnv[:i]
	}
	return canonical(tmuxEnv)
}

// ServerPIDFromEnv extracts the server's pid from a $TMUX value
// ("socket,pid,session"), which tmux gives the processes of its panes; ok is
// false when it names none. Like tmux, it takes the socket to end at the
// first comma.
func ServerPIDFromEnv(tmuxEnv string) (pid int, ok bool) {
	f := strings.SplitN(tmuxEnv, ",", 3)
	if len(f) != 3 {
		return 0, false
	}
	pid, err := strconv.Atoi(f[1])
	return pid, err == nil && pid > 0
}

// ServerByName resolves a socket name (as for tmux -L) or a path to a Server.
func ServerByName(name string) Server {
	if strings.ContainsRune(name, '/') {
		return Server{Socket: canonical(name)}
	}
	return Server{Socket: filepath.Join(SocketDir(), name)}
}

// DefaultServer is the server the caller is attached to, or the default socket.
func DefaultServer() Server {
	if env := os.Getenv("TMUX"); env != "" {
		return Server{Socket: SocketFromEnv(env)}
	}
	return ServerByName("default")
}

// Servers lists every tmux socket of the current user, the caller's
// server first, in bounded batches within the caller's budget. Sockets are
// returned whether or not a server is listening on them.
func Servers(ctx context.Context) ([]Server, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var out []Server
	seen := map[string]bool{}
	add := func(p string) {
		if seen[p] {
			return
		}
		seen[p] = true
		out = append(out, Server{Socket: p})
	}
	if env := os.Getenv("TMUX"); env != "" {
		add(SocketFromEnv(env))
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	dir := SocketDir()
	entries, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	for _, e := range entries {
		if e.Type()&os.ModeSocket != 0 {
			add(filepath.Join(dir, e.Name()))
		}
	}
	return out, nil
}

var versionRE = regexp.MustCompile(`(\d+)\.(\d+)`)

// VersionAtLeast compares a tmux version string such as "3.3a" or "next-3.6".
func VersionAtLeast(v string, major, minor int) bool {
	m := versionRE.FindStringSubmatch(v)
	if m == nil {
		return strings.HasPrefix(v, "next") || v == "master"
	}
	ma, _ := strconv.Atoi(m[1])
	mi, _ := strconv.Atoi(m[2])
	return ma > major || (ma == major && mi >= minor)
}
