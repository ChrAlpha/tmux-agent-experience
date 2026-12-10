package query

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/helper"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// Start opens a tmux window for an agent beside the pane tmag runs in, where
// the person can watch it and take it over, and leaves it there: the agent
// is tmux's, not tmag's. A start names an agent, or a template the person
// set as @tmag-start-NAME; nobody else gives tmag a command to run.

// TemplateOption prefixes the tmux options that hold the person's commands
// for tmag start, one per name.
const TemplateOption = "@tmag-start-"

// WorktreesOption is the tmux option naming the directory, under the
// repository's main worktree unless absolute, that tmag start --worktree
// adds worktrees in.
const WorktreesOption = "@tmag-worktrees"

// templateName is what a template may be called, and windowName what a
// started agent's window may be, so that the name is a target tmag takes:
// one made only of what a session id holds would be taken for an id's
// prefix, which resolves first.
var (
	templateName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)
	windowName   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$`)
	idLike       = regexp.MustCompile(`^[0-9a-f-]+$`)
)

// ErrNoWindow reports a start from no tmux pane: tmag opens the agent's
// window beside the pane it runs in.
var ErrNoWindow = errors.New("tmag start opens a window beside the tmux pane it runs in, and runs in none")

// StartOptions say what to start, where, and the first prompt.
type StartOptions struct {
	Agent    string // claude, codex, pi or omp, or
	Template string // the NAME of @tmag-start-NAME
	Dir      string // the directory; "" for that of the pane tmag runs in
	Worktree string // a branch to start in a worktree of its own
	Name     string // the window's name; "" for the one tmux gives it
	Text     string // the first prompt; "" for none
	Ask      Ask
	// Resume opens the agent's own picker of the sessions it ran in Dir
	// instead, for the person to pick one; it takes no Text or Worktree.
	Resume bool
	// Shown bounds the wait for the agent to show its session; 0 leaves it
	// to ctx, which bounds the whole start.
	Shown time.Duration
}

// Started is what a start opened: the agent's pane, the session it shows,
// and the delivery of its first prompt, if one went through tmag's verbs
// (Codex and Antigravity CLI take theirs with their command). A resume opened the
// agent's picker, which shows no session yet.
type Started struct {
	Pane     eventlog.PaneRef `json:"pane"`
	Session  Session          `json:"session"`
	Dir      string           `json:"dir"`
	Seq      int64            `json:"seq"`
	Resume   bool             `json:"-"`
	Delivery *Delivery        `json:"-"`
}

// firstPrompt is the first prompt tmag gives, with its command, an agent
// it starts that shows its session only from its first prompt, as Codex
// and Antigravity CLI do; its task follows, through send, once that turn
// ends.
const firstPrompt = "tmag started you in this tmux window. Reply ready, and wait for the next prompt."

// firstPrompts are what such an agent's command takes before its first
// prompt.
var firstPrompts = map[string]string{proc.Codex: "--", proc.Agy: "-i"}

// Start opens a window for the agent o names in o.Dir, waits until its pane
// shows its session, logs the Start event, and gives it o.Text as send
// would. A program the window would not find is a MissingError, before any
// window opens. A pane that shows no session before ctx ends, or o.Shown
// passes, is a NotShownError: the window stays, for the person to see what
// holds it. A window that closes before then is ErrClosed, and a DeadError
// too when tmux keeps its pane, dead.
//
// A resume opens the agent's picker of its sessions in the window instead,
// and ends there: the session the person picks shows once they pick it, as
// one started in a pane does, and no Start event is logged for it. Its Seq
// is the log's head before the window opened. Only the person works a
// picker, so an agent's resume is refused.
func Start(ctx context.Context, log *eventlog.Log, o StartOptions) (Started, error) {
	text := strings.TrimRight(tmux.SanitizePrompt(o.Text), "\n")
	switch first, _, _ := strings.Cut(strings.TrimLeft(text, " \t\n"), "\n"); {
	case o.Resume && o.Text != "":
		return Started{}, fmt.Errorf("%w: a resume picker takes no prompt: the person prompts the session they pick there", errUsage)
	case o.Resume && o.Worktree != "":
		return Started{}, fmt.Errorf("%w: a resume picker opens in the directory the sessions ran in, which a worktree to add is not", errUsage)
	case o.Text != "" && strings.TrimSpace(text) == "":
		return Started{}, fmt.Errorf("%w: the prompt is empty", errUsage)
	case strings.HasPrefix(strings.ToLower(first), Marker):
		return Started{}, ErrMarker
	case o.Name != "" && (!windowName.MatchString(o.Name) || idLike.MatchString(o.Name)):
		return Started{}, fmt.Errorf("%w: a window is named by up to 32 letters, digits, - and _, starting with a letter or digit, and not only by 0-9, a-f and -, which a session id is made of", errUsage)
	}
	v, w, caller, err := prepareWorld(ctx, log)
	if err != nil {
		return Started{}, err
	}
	if o.Resume && caller.By != nil {
		return Started{}, &RefusedError{RefuseAgent, "only the person picks a session in an agent's resume picker"}
	}
	here, ok := w.Enclosing(os.Getpid())
	switch {
	case !ok && len(w.Unlisted) > 0 && w.Proc.UnderTmux(os.Getpid()):
		// A server tmag may run in did not list its panes: which pane tmag
		// runs in is unknown, not none.
		return Started{}, fmt.Errorf("the pane tmag runs in: %w", ErrUnlisted)
	case !ok:
		return Started{}, ErrNoWindow
	}
	srv := tmux.Server{Socket: here.Server}
	dir := o.Dir
	if dir == "" {
		dir = here.Path
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() || !filepath.IsAbs(dir) {
		return Started{}, fmt.Errorf("%w: %q is no absolute path of a directory", errUsage, dir)
	}
	// The window's shell looks its program up from the directory it opens
	// in: dir, or a worktree tmag may yet add.
	opens := dir
	if o.Worktree != "" {
		opens = ""
	}
	agent, command, err := startCommand(ctx, srv, o, opens)
	if err == nil && o.Resume {
		command, err = resumeCommand(agent, command)
	}
	if err != nil {
		return Started{}, err
	}
	// A prompt is checked as far as it can be before the window opens: one
	// refused afterwards would leave an agent that has nothing to do.
	if text != "" {
		if _, err := header(caller, o.Ask); err != nil {
			return Started{}, err
		}
		if _, err := deepened(ctx, v, caller); err != nil && (o.Ask == AskReply || o.Ask == AskFinal) {
			return Started{}, err
		}
	}
	first, unshown := firstPrompts[agent]
	if unshown && !o.Resume {
		command += " " + first + " " + tmux.Quote(firstPrompt)
	}
	taken := fmt.Errorf("%w: a window of tmux session %s is named %s already, and a name names one window", errUsage, here.Session, o.Name)
	if o.Name != "" && o.Worktree != "" {
		// A name taken now is refused before a worktree is added for nothing;
		// the window's opening decides.
		if n, err := srv.WindowsNamed(ctx, "="+here.Session+":", o.Name); err == nil && n > 0 {
			return Started{}, taken
		}
	}
	if o.Worktree != "" {
		if dir, err = worktree(ctx, srv, dir, o.Worktree); err != nil {
			return Started{}, err
		}
	}
	// Every event of the session a picker resumes comes after the head
	// read before its window opens.
	var head int64
	if o.Resume {
		if head, err = log.Head(ctx); err != nil {
			return Started{}, err
		}
	}
	// The agent replaces the shell tmux runs its command with, as it does a
	// person's shell, so it holds the pane's foreground.
	id, err := srv.NewWindow(ctx, here, dir, o.Name, "exec "+command)
	switch {
	case errors.Is(err, tmux.ErrNameTaken) && o.Worktree != "":
		return Started{}, fmt.Errorf("%w; the worktree %s stays", taken, dir)
	case errors.Is(err, tmux.ErrNameTaken):
		return Started{}, taken
	}
	if err != nil {
		return Started{}, fmt.Errorf("opening a window for %s: %w", agent, err)
	}
	pane := eventlog.PaneRef{Server: here.Server, ID: id}
	if o.Resume {
		return Started{Pane: pane, Dir: dir, Seq: head, Resume: true}, nil
	}
	st := Started{Pane: pane, Dir: dir}
	store := session.Store{Dir: log.Dir}
	shown := ctx
	if o.Shown > 0 {
		var cancel context.CancelFunc
		shown, cancel = context.WithTimeout(ctx, o.Shown)
		defer cancel()
	}
	if st.Session, err = WaitShown(shown, store, pane); err != nil {
		var dead *DeadError
		switch {
		case errors.As(err, &dead):
			err = fmt.Errorf("%s started in %s, and %w: %w", agent, id, ErrClosed, dead)
		case errors.Is(err, ErrNotFound):
			err = fmt.Errorf("%s started in %s, and %w", agent, id, ErrClosed)
		case shown.Err() != nil:
			err = &NotShownError{Pane: pane, Err: shown.Err()}
		}
		return st, err
	}
	if st.Seq, err = logStart(ctx, log, &st.Session, pane, dir, o.Template, caller); err != nil {
		if !errors.Is(err, ErrEnded) {
			err = fmt.Errorf("%w: %w", ErrUnlogged, err)
		}
		if text != "" {
			err = errors.Join(ErrNotGiven, err)
		}
		return st, &StartedError{Session: st.Session, Err: err}
	}
	if text == "" {
		return st, nil
	}
	if unshown {
		// Its task waits for the turn of its first prompt to end; the pane
		// may show the session before that turn starts.
		if _, err := Wait(ctx, store, st.Session, WaitOptions{States: []string{adapter.Idle}, Turned: true}); err != nil {
			return st, &StartedError{Session: st.Session, Err: errors.Join(ErrNotGiven, err)}
		}
	}
	d, err := Send(ctx, log, st.Session.ID, text, o.Ask)
	st.Delivery = &d
	if err != nil {
		err = &StartedError{Session: st.Session, Err: err}
	}
	return st, err
}

// ErrNotGiven reports a started agent its prompt was not given to, and
// ErrUnlogged one whose Start event could not be logged.
var (
	ErrNotGiven = errors.New("its prompt was not given")
	ErrUnlogged = errors.New("its start was not logged")
)

// StartedError reports a start whose agent started, and whose prompt then
// met Err: starting it again would start another.
type StartedError struct {
	Session Session
	Err     error
}

func (e *StartedError) Error() string {
	return fmt.Sprintf("%s started as %s, then: %v", e.Session.Agent, e.Session.ID, e.Err)
}

func (e *StartedError) Unwrap() error { return e.Err }

// NotShownError reports a started agent whose pane showed no session in
// time: a trust dialog, a login or a missing thread-id title item may hold
// it.
type NotShownError struct {
	Pane eventlog.PaneRef
	Err  error
}

func (e *NotShownError) Error() string {
	return fmt.Sprintf("the agent started in %s, which shows no session tmag can prove yet: %v", e.Pane.ID, e.Err)
}

func (e *NotShownError) Unwrap() error { return e.Err }

// ErrClosed reports a started agent whose window closed before its pane
// showed a session: the agent exited at once, as one that cannot start
// there does, or the person closed it. A pane whose program ended reads so
// too, although tmux keeps it while remain-on-exit is on: nothing runs
// there any more.
var ErrClosed = errors.New("its window closed before it showed a session")

// MissingError refuses a start whose program the window it opens would not
// find (see onPath): the agent would never run, and its window would close
// at once. Found are the agents this computer has, to start instead.
type MissingError struct {
	Agent    string
	Template string // the template whose command names Program, if one does
	Program  string
	Found    []string
}

func (e *MissingError) Error() string {
	why := "is not on the PATH tmag runs with, the one the window it opens gets"
	if filepath.IsAbs(e.Program) {
		why = "names no program this computer can run"
	}
	if e.Template == "" {
		return fmt.Sprintf("%v: %s %s", errUsage, e.Program, why)
	}
	return fmt.Sprintf("%v: %s%s runs %s, which %s", errUsage, TemplateOption, e.Template, e.Program, why)
}

// Unwrap makes it a usage error: the start opened nothing, and opens
// nothing until the program is there.
func (e *MissingError) Unwrap() error { return errUsage }

// errUsage marks a start whose options are wrong.
var errUsage = errors.New("usage")

// IsUsage reports a start refused for its options.
func IsUsage(err error) bool { return errors.Is(err, errUsage) }

// startCommand is the agent o names and the command its window runs: the
// agent's own name, or the template's command, whose first word must run
// an agent's program, one tmag knows or a declared agent's, and name a
// program the window, opened in dir, finds (see onPath). A declared agent
// starts only from a template: what a start runs is the person's.
func startCommand(ctx context.Context, srv tmux.Server, o StartOptions, dir string) (agent, command string, err error) {
	if o.Template == "" {
		if !proc.IsAgent(o.Agent) {
			return "", "", fmt.Errorf("%w: start one of %s, or a template", errUsage, strings.Join(proc.Agents, ", "))
		}
		if !onPath(o.Agent, dir) {
			return "", "", missing(o.Agent, "", o.Agent)
		}
		return o.Agent, o.Agent, nil
	}
	if !templateName.MatchString(o.Template) {
		return "", "", fmt.Errorf("%w: a template is named by lowercase letters, digits, - and _", errUsage)
	}
	command, err = srv.Option(ctx, TemplateOption+o.Template)
	if err != nil {
		return "", "", err
	}
	command = strings.TrimSpace(command)
	if command == "" {
		return "", "", fmt.Errorf("%w: no %s%s is set on this tmux server", errUsage, TemplateOption, o.Template)
	}
	fields := strings.Fields(command)
	agent = filepath.Base(fields[0])
	if !proc.IsKind(agent) {
		return "", "", fmt.Errorf("%w: %s%s runs %s, which is no agent's program", errUsage, TemplateOption, o.Template, fields[0])
	}
	if !onPath(fields[0], dir) {
		return "", "", missing(agent, o.Template, fields[0])
	}
	return agent, command, nil
}

// resumes are what each agent's command takes to open its own picker of
// the sessions it ran in its directory, where the session the person picks
// goes on: tmag was seen to open each, and to show the session picked
// there, in Claude Code 2.1.332, Codex 0.172, Pi 1.7.0 and oh-my-pi
// 18.18.6. Codex's is a subcommand, after which it still takes the options
// a template gives before it, as -c and --no-daemon were seen to.
// Antigravity CLI 1.5 resumes only a conversation its command names.
var resumes = map[string]string{proc.Claude: "--resume", proc.Codex: "resume", proc.Pi: "--resume", proc.OMP: "--resume"}

// resumeCommand is command, the agent's own or a template's, made to open
// the agent's resume picker.
func resumeCommand(agent, command string) (string, error) {
	arg, ok := resumes[agent]
	if !ok {
		return "", fmt.Errorf("%w: tmag opens no resume picker of %s", errUsage, agent)
	}
	return command + " " + arg, nil
}

// missing is the refusal of a start whose program, the agent's or the
// template's, the window would not find.
func missing(agent, template, program string) *MissingError {
	e := &MissingError{Agent: agent, Template: template, Program: program}
	for _, a := range installedAgents() {
		e.Found = append(e.Found, a.Name)
	}
	return e
}

// plainWord is a program's word a shell runs as written: none of its
// characters is one a shell expands, unquotes or splits at.
var plainWord = regexp.MustCompile(`^[A-Za-z0-9._+,:@%/-]+$`)

// onPath reports whether the window tmag opens in dir finds the program a
// command's first word names. tmux gives a window the PATH of the client
// that asks for it, which is tmag, and the window's shell looks a name up
// in each of its entries: an absolute one as it is, a relative or empty
// one, which it takes for ".", from the window's directory, whatever
// directory tmag runs in. The file system answers for each, and for an
// absolute path, with the path as the shell hands it over: a ".." after a
// symbolic link leads where the link does. With no dir, for a window whose
// directory is not known, a relative entry may hold the program, and
// counts as holding it. Any other word, a path from the window's directory
// or one a shell expands, is the window's shell's to resolve, and counts as
// found.
func onPath(word, dir string) bool {
	switch {
	case !plainWord.MatchString(word), strings.Contains(word, "/") && !filepath.IsAbs(word):
		return true
	case filepath.IsAbs(word):
		return program(word)
	}
	for _, entry := range filepath.SplitList(os.Getenv("PATH")) {
		if !filepath.IsAbs(entry) {
			if dir == "" {
				return true
			}
			entry = dir + "/" + entry
		}
		if program(entry + "/" + word) {
			return true
		}
	}
	return false
}

// program reports whether path names a program this user may run: what
// the system's lookup accepts for it, a file, through any symbolic links,
// that the kernel lets the user execute.
func program(path string) bool {
	_, err := exec.LookPath(path)
	return err == nil
}

// worktree is the directory of branch's worktree of the repository dir is
// in, under the main worktree's root for them: one git lists there on that
// branch, or one tmag adds, from dir's HEAD if the branch is new. tmag never
// removes one, nor takes as a worktree a directory git does not list.
func worktree(ctx context.Context, srv tmux.Server, dir, branch string) (string, error) {
	if err := gitRun(ctx, dir, "check-ref-format", "--branch", branch); err != nil {
		return "", fmt.Errorf("%w: %q is no branch name", errUsage, branch)
	}
	out, err := gitOutput(ctx, dir, "worktree", "list", "--porcelain")
	if err != nil {
		return "", fmt.Errorf("%w: %s is in no git repository", errUsage, dir)
	}
	trees := worktrees(out)
	if len(trees) == 0 || trees[0].bare {
		return "", fmt.Errorf("%w: the repository of %s has no main worktree", errUsage, dir)
	}
	root, _ := srv.Option(ctx, WorktreesOption)
	if root = strings.TrimSpace(root); root == "" {
		root = ".worktrees"
	}
	if !filepath.IsAbs(root) {
		root = filepath.Join(trees[0].path, root)
	}
	path := filepath.Join(root, filepath.FromSlash(branch))
	for _, t := range trees {
		if !sameDir(t.path, path) {
			continue
		}
		if t.branch != "refs/heads/"+branch {
			return "", fmt.Errorf("%w: %s is a worktree, not on %s", errUsage, path, branch)
		}
		return path, nil
	}
	if _, err := os.Lstat(path); err == nil {
		return "", fmt.Errorf("%w: %s exists and is no worktree of %s", errUsage, path, trees[0].path)
	}
	if gitRun(ctx, dir, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch) == nil {
		return path, gitRun(ctx, dir, "worktree", "add", path, branch)
	}
	return path, gitRun(ctx, dir, "worktree", "add", "-b", branch, path, "HEAD")
}

// tree is a worktree as git worktree list --porcelain lists it.
type tree struct {
	path, branch string
	bare         bool
}

// worktrees parses git worktree list --porcelain: the main worktree first.
func worktrees(out string) []tree {
	var trees []tree
	for _, block := range strings.Split(strings.TrimSpace(out), "\n\n") {
		var t tree
		for _, line := range strings.Split(block, "\n") {
			key, value, _ := strings.Cut(line, " ")
			switch key {
			case "worktree":
				t.path = value
			case "branch":
				t.branch = value
			case "bare":
				t.bare = true
			}
		}
		if t.path != "" {
			trees = append(trees, t)
		}
	}
	return trees
}

// sameDir reports whether a and b name the same directory, symbolic links
// resolved where they exist.
func sameDir(a, b string) bool {
	resolve := func(p string) string {
		if r, err := filepath.EvalSymlinks(p); err == nil {
			return r
		}
		return filepath.Clean(p)
	}
	return resolve(a) == resolve(b)
}

// gitRun runs git in dir.
func gitRun(ctx context.Context, dir string, args ...string) error {
	_, err := gitOutput(ctx, dir, args...)
	return err
}

// gitOutput runs git in dir and returns its output.
func gitOutput(ctx context.Context, dir string, args ...string) (string, error) {
	out, err := helper.Command(ctx, "git", append([]string{"-C", dir}, args...)...).Output()
	if err != nil {
		var exit interface{ ExitCode() int }
		if errors.As(err, &exit) {
			return "", fmt.Errorf("git %s: exit %d", args[0], exit.ExitCode())
		}
		return "", fmt.Errorf("git %s: %w", args[0], err)
	}
	return string(out), nil
}

// logStart logs the Start event of a session tmag started: who started it,
// in which pane and directory, and by which template. The first start of a
// proven agent session to record itself under the session's lock becomes
// its started_by, which no later start replaces: what a start proves is
// that it launched an agent showing the session, not whether the session
// ran before, as one a template resumes did, nor which of two starts at
// once launched first. The StartedBy event that follows the Start reports
// the session with it. s becomes the session as recorded.
func logStart(ctx context.Context, log *eventlog.Log, s *Session, pane eventlog.PaneRef, dir, template string, c Caller) (int64, error) {
	store := session.Store{Dir: log.Dir}
	ev := eventlog.Event{Event: eventlog.Start, Agent: s.Agent, Session: s.ID, Cwd: dir, Pane: &pane, Template: template}
	c.stamp(&ev)
	err := store.Lock(ctx, s.Agent, s.ID, func() error {
		rec, ok, err := store.Get(ctx, s.Agent, s.ID)
		if err != nil {
			return err
		}
		if !ok {
			if err := log.Append(ctx, &ev); err != nil {
				return err
			}
			return fmt.Errorf("%w: %s ended before its start was recorded", ErrEnded, s.ID)
		}
		if rec.StartedBy != nil || c.By == nil || c.By.Session == "" {
			*s = sessionOf(rec, s.Panes)
			return log.Append(ctx, &ev)
		}
		by := asker(c)
		rec.StartedBy = &by
		if err := store.Put(ctx, rec); err != nil {
			return err
		}
		*s = sessionOf(rec, s.Panes)
		if err := log.Append(ctx, &ev); err != nil {
			return err
		}
		report := eventlog.Event{Event: eventlog.StartedBy}
		rec.Report(&report)
		return log.Append(ctx, &report)
	})
	return ev.Seq, err
}
