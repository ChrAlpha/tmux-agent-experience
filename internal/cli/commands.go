package cli

import (
	"cmp"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"
	"unicode"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/attach"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/hook"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
	"github.com/ChrAlpha/tmux-agent-experience/internal/transcript"
)

// cmdHook always exits 0 and never writes stdout: a broken tmag must not
// disturb the agent. Failures go to <state dir>/hook.log.
func (a *app) cmdHook(args []string) (code int) {
	if len(args) != 1 || !proc.IsKind(args[0]) {
		fmt.Fprintln(a.stderr, "usage: tmag hook <"+strings.Join(proc.Agents, "|")+"|PROGRAM>")
		return ExitOK
	}
	start := a.startedAt()
	ctx, cancel := a.hookContext()
	defer cancel()
	defer func() {
		if r := recover(); r != nil {
			a.recordHookError(args[0], fmt.Errorf("panic: %v", r))
			code = ExitOK
		}
	}()
	err := hook.Run(ctx, hook.Input{Agent: args[0], Payload: a.stdin, Log: a.log, PID: os.Getpid()})
	if err != nil {
		a.recordHookError(args[0], err)
	} else {
		a.recordHookSlow(args[0], start)
	}
	return ExitOK
}

func (a *app) cmdList(args []string) int {
	fs := flag.NewFlagSet("list", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	mine := fs.Bool("mine", false, "")
	calls := fs.Bool("calls", false, "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) > 0 {
		err = fmt.Errorf("unexpected argument %q", pos[0])
	}
	if err == nil && *calls && !a.json {
		err = errors.New("--calls adds to the JSON document: use it with --json")
	}
	if err != nil {
		return a.usageError("list", err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	snap, err := query.TakeSnapshot(ctx, a.log)
	if err != nil {
		return a.fail("list", err)
	}
	at := time.Now().UTC()
	// Ids are cut among every session, which targets resolve among, also
	// where --mine lists only some of them.
	ids := make([]string, len(snap.Sessions))
	for i, s := range snap.Sessions {
		ids[i] = s.ID
	}
	if *mine {
		if snap.Caller.By == nil || snap.Caller.By.Session == "" {
			return a.usageError("list", errors.New("--mine lists the agents tied to the agent session running it, and tmag proves none of yours"))
		}
		snap.View = snap.Mine(snap.Caller)
	}
	if a.json && *calls {
		sessions := make([]running, len(snap.Sessions))
		for i, s := range snap.Sessions {
			sessions[i] = running{Session: s, Calls: snap.Calls(s), Title: snap.PaneTitle(s)}
		}
		a.emit(map[string]any{"seq": snap.Seq, "at": at, "caller": snap.Caller, "sessions": sessions, "panes": snap.Panes})
		return ExitOK
	}
	if a.json {
		a.emit(map[string]any{"seq": snap.Seq, "caller": snap.Caller, "sessions": snap.Sessions, "panes": snap.Panes})
		return ExitOK
	}
	a.printView(snap.View, snap.Caller, idNames(ids))
	if hint := codexHint(snap.View); hint != "" {
		fmt.Fprintln(a.stderr, "\n"+hint)
	}
	return ExitOK
}

// running is a session as list --calls gives it: with the tool calls it
// runs and what its pane's title says it works on, which no event reports,
// so that a client reads them for every session at once.
type running struct {
	query.Session
	Calls []session.Call `json:"calls"`
	Title string         `json:"title,omitempty"`
}

// printView lists every agent pane, then every session no pane shows,
// marking the caller's own session, and for the others the agent session
// that started each and how it is tied to the caller; name names a session.
func (a *app) printView(v query.View, caller query.Caller, name func(string) string) {
	if len(v.Panes) == 0 && len(v.Sessions) == 0 {
		fmt.Fprintln(a.stdout, "no agents")
		return
	}
	// Targets resolve on the caller's tmux server; a pane on another is
	// named server:%N.
	here := tmux.DefaultServer().Socket
	home, _ := os.UserHomeDir()
	short := func(path string) string {
		if home != "" && strings.HasPrefix(path, home) {
			return "~" + strings.TrimPrefix(path, home)
		}
		return path
	}
	own := func(s query.Session) string {
		ties := v.TiesOf(caller, s)
		if ties.Own {
			return name(s.ID) + " (you)"
		}
		var marks []string
		switch {
		case ties.Started:
			marks = append(marks, "started by you")
		case s.StartedBy != nil:
			marks = append(marks, "started by "+name(s.StartedBy.Session))
		}
		if ties.OwesYou {
			marks = append(marks, "owes you")
		}
		if ties.YouOwe {
			marks = append(marks, "you owe it")
		}
		if len(marks) == 0 {
			return name(s.ID)
		}
		return name(s.ID) + " (" + strings.Join(marks, ", ") + ")"
	}
	tw := tabwriter.NewWriter(a.stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "TARGET\tWINDOW\tPANE\tAGENT\tSTATE\tFOR\tID\tCWD")
	for _, p := range v.Panes {
		target := p.Target
		if p.Server != here {
			target = filepath.Base(p.Server) + "/" + target
		}
		pane := paneName(here, p.Server, p.ID)
		state, since, id := adapter.Unknown, (*time.Time)(nil), "-"
		if s, ok := v.Session(p.Agent, p.Session); ok {
			state, since, id = describe(s.State, s.Kind), s.Since, own(s)
			if p.View == attach.ViewSubagent {
				state += " [subagent]"
			}
		}
		window := p.Window
		if window == "" {
			window = "-"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n", target, window, pane, p.Agent, state, age(since), id, short(p.Cwd))
	}
	for _, s := range v.Sessions {
		if len(s.Panes) == 0 {
			fmt.Fprintf(tw, "-\t-\t-\t%s\t%s\t%s\t%s\t%s\n", s.Agent, describe(s.State, s.Kind), age(s.Since), own(s), short(s.Cwd))
		}
	}
	tw.Flush()
}

// paneName names a pane as targets take it: %N on the caller's tmux server
// (here), server:%N on another.
func paneName(here, server, id string) string {
	if server == here {
		return id
	}
	return serverName(server) + ":" + id
}

// serverName names a tmux server as targets take it: its socket's name when
// it is in tmux's socket directory, else its path.
func serverName(socket string) string {
	if filepath.Dir(socket) == tmux.SocketDir() {
		return filepath.Base(socket)
	}
	return socket
}

// codexHint explains how to let Codex panes show their sessions, when some
// Codex pane shows none while a Codex session runs in the shared daemon.
func codexHint(v query.View) string {
	unshown := false
	for _, p := range v.Panes {
		unshown = unshown || (p.Agent == proc.Codex && p.Session == "")
	}
	for _, s := range v.Sessions {
		if unshown && s.Agent == proc.Codex && s.Runtime == string(proc.Service) && len(s.Panes) == 0 {
			return codexTitleHint
		}
	}
	return ""
}

// codexTitleHint is the one setting Codex needs for tmag to see which pane
// shows which thread when threads run in its shared daemon.
const codexTitleHint = "Codex runs these threads in its shared daemon, where only the terminal title can show which pane displays which. " +
	"In Codex, run /title and turn on thread-id once; or launch codex --no-daemon."

func describe(state, kind string) string {
	if kind != "" {
		return state + " (" + kind + ")"
	}
	return state
}

func age(t *time.Time) string {
	if t == nil {
		return "-"
	}
	d := time.Since(*t).Round(time.Second)
	switch {
	case d < time.Minute:
		return fmt.Sprintf("%ds", int(d.Seconds()))
	case d < time.Hour:
		return fmt.Sprintf("%dm", int(d.Minutes()))
	case d < 48*time.Hour:
		return fmt.Sprintf("%dh", int(d.Hours()))
	}
	return fmt.Sprintf("%dd", int(d.Hours()/24))
}

func (a *app) resolve(ctx context.Context, target string) (query.Target, error) {
	v, err := query.LoadTarget(ctx, a.store(), target)
	if err != nil {
		return query.Target{}, err
	}
	return query.Resolve(ctx, v, target)
}

func (a *app) store() session.Store { return session.Store{Dir: a.log.Dir} }

func (a *app) cmdInspect(args []string) int {
	fs := flag.NewFlagSet("inspect", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	n := fs.Int("events", 20, "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) != 1 {
		err = errors.New("expected one target")
	}
	if err != nil {
		return a.usageError("inspect", err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	loaded, err := query.LoadTarget(ctx, a.store(), pos[0])
	if err != nil {
		return a.failOn("inspect", pos[0], err)
	}
	t, err := query.Resolve(ctx, loaded, pos[0])
	if err != nil {
		return a.failOn("inspect", pos[0], err)
	}
	events := []eventlog.Event{}
	var calls []session.Call
	if t.Session != nil {
		if events, err = query.SessionEvents(ctx, a.log, t.Session.ID, *n); err != nil {
			return a.failOn("inspect", pos[0], err)
		}
		if events == nil {
			events = []eventlog.Event{}
		}
		calls = loaded.Calls(*t.Session)
	}
	// The title the agent set for its pane says what it works on.
	title := ""
	switch {
	case t.Pane != nil:
		title = query.Title(ctx, t.Pane.Server, t.Pane.ID)
	case t.Session != nil && len(t.Session.Panes) > 0:
		title = query.Title(ctx, t.Session.Panes[0].Server, t.Session.Panes[0].ID)
	}
	if a.json {
		doc := map[string]any{"session": t.Session, "pane": t.Pane, "events": events}
		if t.Session != nil {
			doc["calls"] = calls
		}
		if title != "" {
			doc["title"] = title
		}
		a.emit(doc)
		return ExitOK
	}
	v := query.View{}
	if t.Pane != nil {
		v.Panes = []query.Pane{*t.Pane}
	}
	if t.Session != nil {
		v.Sessions = []query.Session{*t.Session}
		if t.Pane == nil {
			v.Sessions[0].Panes = nil // list it on its own row
		}
	}
	a.printView(v, query.Caller{}, a.names())
	if title != "" {
		fmt.Fprintf(a.stdout, "\ntitle: %s\n", title)
	}
	if s := t.Session; s != nil {
		fmt.Fprintf(a.stdout, "\nid: %s\nruntime: %s\n", s.ID, s.Runtime)
		if !s.LastHookAt.IsZero() {
			fmt.Fprintf(a.stdout, "last hook: %s (contact only)\n", s.LastHookAt.UTC().Format(time.RFC3339Nano))
		}
		if s.Reason != "" {
			fmt.Fprintf(a.stdout, "reason: %s\n", s.Reason)
		}
		if b := s.StartedBy; b != nil {
			fmt.Fprintf(a.stdout, "started by: %s %s\n", b.Agent, b.Session)
		}
		for _, o := range s.Owes {
			fmt.Fprintf(a.stdout, "owes: %s %s (%s, depth %d)\n", o.To.Agent, o.To.Session, o.Kind, o.Depth)
		}
		here := tmux.DefaultServer().Socket
		for _, p := range s.Panes {
			fmt.Fprintf(a.stdout, "shown in: %s (%s, %s)\n", paneName(here, p.Server, p.ID), p.Evidence, p.View)
		}

		// Tool calls that run, by the names the agent gives their tools.
		for _, c := range calls {
			var what []string
			if !c.Since.IsZero() {
				what = append(what, "since "+c.Since.Local().Format("15:04:05"))
			}
			if c.Agent != "" {
				what = append(what, "subagent "+c.Agent)
			}
			line := "running: " + c.Tool
			if len(what) > 0 {
				line += " (" + strings.Join(what, ", ") + ")"
			}
			fmt.Fprintln(a.stdout, line)
		}

		// Open requests, by the ids request and answer take.
		for _, r := range s.Requests {
			what := r.Kind
			if r.Tool != "" {
				what += ", " + r.Tool
			}
			if r.Agent != "" {
				what += ", subagent " + r.Agent
			}
			fmt.Fprintf(a.stdout, "request: %s (%s)\n", r.ID, what)
		}
	}
	for _, e := range events {
		what := describe(e.State, e.Kind)
		if e.Reason != "" {
			what += " " + e.Reason
		}
		fmt.Fprintf(a.stdout, "%6d  %s  %-18s %s\n", e.Seq, e.Time.Local().Format("15:04:05"), e.Event, what)
	}
	return ExitOK
}

func (a *app) signalContext() (context.Context, context.CancelFunc) {
	if a.ctx != nil {
		return context.WithCancel(a.ctx)
	}
	return signalContext()
}

func signalContext() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
}

func (a *app) cmdRead(args []string) int {
	fs := flag.NewFlagSet("read", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	lines := fs.Int("lines", 100, "")
	last := fs.Bool("last", false, "")
	turns := fs.Int("turns", 0, "")
	turn := fs.String("turn", "", "")
	before := fs.String("before", "", "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) != 1 {
		err = errors.New("expected one target")
	}
	if err == nil && *lines <= 0 {
		err = errors.New("--lines must be positive")
	}
	if err == nil && flagSet(fs, "turns") && (*turns < 1 || *turns > transcript.MaxTurns) {
		err = fmt.Errorf("--turns reads 1 to %d turns", transcript.MaxTurns)
	}
	if err == nil && flagSet(fs, "turns") && (*last || flagSet(fs, "lines")) {
		err = errors.New("--turns reads the agent's turns, not its last reply or lines of its pane; drop --last and --lines")
	}
	if err == nil && *last && flagSet(fs, "lines") {
		err = errors.New("--last reads the agent's reply, not lines of its pane; drop --lines")
	}
	if err == nil && flagSet(fs, "turn") && (*last || flagSet(fs, "lines") || flagSet(fs, "turns") || flagSet(fs, "before")) {
		err = errors.New("--turn reads one turn whole, not the last reply, turns or lines of its pane; drop --last, --turns, --before and --lines")
	}
	if err == nil && flagSet(fs, "turn") && !turnID(*turn) {
		err = errors.New("--turn takes a turn's id, as --turns gives it")
	}
	if err == nil && flagSet(fs, "before") && !flagSet(fs, "turns") {
		err = errors.New("--before reads the turns before one: add --turns N, how many")
	}
	if err == nil && flagSet(fs, "before") && !turnID(*before) {
		err = errors.New("--before takes a turn's id, as --turns gives it")
	}
	if err != nil {
		return a.usageError("read", err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	if flagSet(fs, "turn") {
		s, t, err := query.Turn(ctx, a.store(), pos[0], *turn)
		if err != nil {
			return a.failOn("read", pos[0], err)
		}
		if a.json {
			a.emit(map[string]any{"session": s, "turns": []transcript.Turn{t}})
			return ExitOK
		}
		printTurns(a.stdout, []transcript.Turn{t})
		return ExitOK
	}
	if flagSet(fs, "turns") {
		s, ts, earlier, err := query.Turns(ctx, a.store(), pos[0], *turns, *before)
		if err != nil {
			return a.failOn("read", pos[0], err)
		}
		if a.json {
			doc := map[string]any{"session": s, "turns": ts}
			if earlier != nil {
				doc["earlier"] = *earlier
			}
			a.emit(doc)
			return ExitOK
		}
		printTurns(a.stdout, ts)
		return ExitOK
	}
	if *last {
		s, t, err := query.LastReply(ctx, a.store(), pos[0])
		if err != nil {
			return a.failOn("read", pos[0], err)
		}
		if a.json {
			a.emit(map[string]any{"session": s, "turn": t.ID, "text": t.Reply})
			return ExitOK
		}
		fmt.Fprintln(a.stdout, strings.TrimRight(t.Reply, "\n"))
		return ExitOK
	}
	t, err := a.resolve(ctx, pos[0])
	if err != nil {
		return a.failOn("read", pos[0], err)
	}
	if t.Pane == nil {
		return a.failOn("read", pos[0], fmt.Errorf("%w: %s is shown by %d panes; name one", query.ErrAmbiguous, t.Session.ID, len(t.Session.Panes)))
	}
	srv := tmux.Server{Socket: t.Pane.Server}
	if a.json {
		// The text and the screen tmag keys checks come from one shot.
		shot, err := t.Pane.Shot(ctx, *lines)
		if err != nil {
			return a.failOn("read", pos[0], err)
		}
		doc := screenDoc(*lines, shot)
		doc["pane"] = t.Pane
		a.emit(doc)
		return ExitOK
	}
	text, err := srv.Capture(ctx, t.Pane.ID, *lines)
	if err != nil {
		return a.failOn("read", pos[0], err)
	}
	fmt.Fprint(a.stdout, text)
	return ExitOK
}

// screenDoc is what read --lines --json gives of a shot of a pane's last
// lines: ansi, cursor, width and height show the reader what the digest in
// screen tells apart, a menu's selection among them, at the pane's size;
// title, what the agent says it works on, comes from the same shot and is no
// part of the screen.
func screenDoc(lines int, shot tmux.Shot) map[string]any {
	doc := map[string]any{"lines": lines, "text": shot.Text, "ansi": shot.Ansi, "cursor": shot.Cursor,
		"width": shot.Width, "height": shot.Height, "screen": query.Screen(lines, shot)}
	if title := query.TitleOf(shot.Title, shot.Path); title != "" {
		doc["title"] = title
	}
	return doc
}

// turnID reports whether s may be a turn's id, as --turns gives one.
func turnID(s string) bool {
	return s != "" && len(s) <= adapter.MaxName && !strings.ContainsFunc(s, unicode.IsControl)
}

// printTurns writes turns as a person reads them: each prompt quoted, with
// its sender when not the person, then the reply; a blank line between turns.
func printTurns(w io.Writer, turns []transcript.Turn) {
	for i, t := range turns {
		if i > 0 {
			fmt.Fprintln(w)
		}
		for _, p := range t.Prompts {
			text := p.Text
			if p.From != "" {
				text = "(" + p.From + ") " + text
			}
			for line := range strings.SplitSeq(strings.TrimRight(text, "\n"), "\n") {
				fmt.Fprintln(w, strings.TrimRight("> "+line, " "))
			}
		}
		if reply := strings.TrimRight(t.Reply, "\n"); reply != "" {
			fmt.Fprintln(w, reply)
		}
	}
}

// flagSet reports whether the command line set the named flag.
func flagSet(fs *flag.FlagSet, name string) bool {
	set := false
	fs.Visit(func(f *flag.Flag) { set = set || f.Name == name })
	return set
}

// promptText is the prompt a command was given: its words after the
// target, or stdin when there are none or only "-".
func (a *app) promptText(pos []string) (string, error) {
	if len(pos) == 1 || (len(pos) == 2 && pos[1] == "-") {
		b, err := io.ReadAll(io.LimitReader(a.stdin, 1<<20))
		return string(b), err
	}
	return strings.Join(pos[1:], " "), nil
}

func (a *app) cmdSend(args []string) int {
	fs := flag.NewFlagSet("send", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	wait := fs.Bool("wait", false, "")
	reply := fs.Bool("reply", false, "")
	timeout := fs.Duration("timeout", 30*time.Minute, "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) < 1 {
		err = errors.New("expected a target")
	}
	if err == nil && *wait && *reply {
		err = errors.New("--reply has the peer prompt you later, which it cannot while --wait keeps your turn going; use one")
	}
	if err != nil {
		return a.usageError("send", err)
	}
	text, err := a.promptText(pos)
	if err != nil {
		return a.failOn("send", pos[0], err)
	}
	ask := query.AskNoAnswer
	switch {
	case *reply:
		ask = query.AskReply
	case *wait:
		ask = query.AskFinal
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	d, err := query.Send(ctx, a.log, pos[0], text, ask)
	if err != nil {
		return a.failOn("send", pos[0], err)
	}
	if !*wait {
		a.reportDelivery("sent to", d)
		return ExitOK
	}
	// A waiter learns before waiting that the receiver may hold its prompt;
	// a person's prompt typed into an idle pane is never held.
	a.reportInbox(d)
	prompted := d.Session.Turn
	return a.awaitAndReport("send", pos[0], d.Session, d.Seq, query.WaitOptions{
		States: []string{adapter.Idle, adapter.Blocked}, Prompted: &prompted, Turn: d.Turn, Sent: d.Sent,
	}, *timeout)
}

// replyRetry is how often a reply tries a busy asker again.
const replyRetry = time.Second

// cmdReply answers a prompt that asked for a reply: the peer gets it through
// its own message channel, or through its pane while idle. A pane-only peer
// that is busy is tried again every replyRetry, until --timeout.
func (a *app) cmdReply(args []string) int {
	fs := flag.NewFlagSet("reply", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	timeout := fs.Duration("timeout", time.Minute, "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) < 1 {
		err = errors.New("expected a target")
	}
	if err != nil {
		return a.usageError("reply", err)
	}
	text, err := a.promptText(pos)
	if err != nil {
		return a.failOn("reply", pos[0], err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	ctx, cancelTimeout := context.WithTimeout(ctx, *timeout)
	defer cancelTimeout()
	for {
		d, err := query.Reply(ctx, a.log, pos[0], text)
		if err == nil {
			a.reportDelivery("replied to", d)
			return ExitOK
		}
		var refused *query.RefusedError
		if !errors.As(err, &refused) || refused.Reason != query.RefuseBusy {
			return a.failOn("reply", pos[0], a.deadline(ctx, *timeout, err))
		}
		select {
		case <-ctx.Done():
			return a.failOn("reply", pos[0], a.deadline(ctx, *timeout, refused))
		case <-time.After(replyRetry):
		}
	}
}

// deadline reports err as a timeout when ctx ran out of time. It keeps
// only err's message: a refusal it wraps would report the timeout as one.
// A refusal delivers nothing, so after one the reply may run again; any
// other error may have come after the reply went out.
func (a *app) deadline(ctx context.Context, timeout time.Duration, err error) error {
	if !errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return err
	}
	if errors.As(err, new(*query.RefusedError)) {
		return undelivered{fmt.Errorf("%w after %s, nothing delivered: %s", errTimeout, timeout, err.Error())}
	}
	return fmt.Errorf("%w after %s; whether the reply was delivered is unknown: %s", errTimeout, timeout, err.Error())
}

// cmdKeys types into a pane for the person, while it still shows the screen
// they read: text as a bracketed paste, then the keys named. With --json the
// receipt carries, as read, the screen the keys made, as read --lines --json
// gives it, for the person to read and type on next.
func (a *app) cmdKeys(args []string) int {
	fs := flag.NewFlagSet("keys", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	screen := fs.String("screen", "", "")
	text := fs.String("text", "", "")
	pos, err := parse(fs, args)
	switch {
	case err != nil:
	case len(pos) < 1:
		err = errors.New("expected a target")
	case *screen == "":
		err = errors.New("--screen names the screen you read, as tmag read TARGET --lines N --json gives it")
	}
	if err != nil {
		return a.usageError("keys", err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	d, err := query.Keys(ctx, a.log, pos[0], *screen, *text, pos[1:])
	switch {
	case errors.Is(err, query.ErrKeys):
		return a.usageError("keys", err)
	case err != nil:
		return a.failOn("keys", pos[0], err)
	}
	if !a.json {
		a.reportDelivery("typed into", d)
		return ExitOK
	}
	doc := deliveryDoc(d)
	if shot, lines, ok := query.SettleScreen(ctx, *d.Pane, *screen); ok {
		doc["read"] = screenDoc(lines, shot)
	}
	a.emit(doc)
	return ExitOK
}

// cmdChanges shows what the working tree of an agent's directory changed
// against HEAD, or one file's patch: read from git, kept nowhere.
func (a *app) cmdChanges(args []string) int {
	fs := flag.NewFlagSet("changes", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	file := fs.String("file", "", "")
	base := fs.String("base", "", "")
	dir := fs.String("dir", "", "")
	pos, err := parse(fs, args)
	switch {
	case err != nil:
	case flagSet(fs, "dir") && len(pos) > 0:
		err = errors.New("--dir names the directory in place of a target")
	case !flagSet(fs, "dir") && len(pos) != 1:
		err = errors.New("expected one target")
	case flagSet(fs, "base") && *base == "":
		err = errors.New("--base names a branch, tag or commit")
	}
	if err != nil {
		return a.usageError("changes", err)
	}
	var since *string
	if flagSet(fs, "base") {
		since = base
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	// A directory is read whether or not a session runs there; a target is
	// an agent's.
	target := "--dir=" + *dir
	list := func() (query.Changes, error) { return query.ChangesIn(ctx, *dir, since) }
	diff := func() (string, string, error) { return query.DiffIn(ctx, *dir, *file, since) }
	if !flagSet(fs, "dir") {
		target = pos[0]
		v, err := query.LoadDir(ctx, a.store(), target)
		if err != nil {
			return a.failOn("changes", target, err)
		}
		list = func() (query.Changes, error) { return query.ListChanges(ctx, v, target, since) }
		diff = func() (string, string, error) { return query.Diff(ctx, v, target, *file, since) }
	}
	failed := func(err error) int {
		if query.IsUsage(err) {
			return a.usageError("changes", err)
		}
		return a.failOn("changes", target, err)
	}
	if *file != "" {
		patch, commit, err := diff()
		if err != nil {
			return failed(err)
		}
		if a.json {
			doc := map[string]any{"file": *file, "patch": patch}
			if since != nil {
				doc["base"] = map[string]string{"ref": *since, "commit": commit}
			}
			a.emit(doc)
		} else {
			fmt.Fprint(a.stdout, patch)
		}
		return ExitOK
	}
	c, err := list()
	if err != nil {
		return failed(err)
	}
	if a.json {
		a.emit(map[string]any{"changes": c})
		return ExitOK
	}
	fmt.Fprintln(a.stdout, c.Top)
	if b := c.Base; b != nil {
		commits := "commits"
		if len(b.Commits)+b.Earlier == 1 {
			commits = "commit"
		}
		fmt.Fprintf(a.stdout, "since %s at %.12s, %d %s:\n", b.Ref, b.Commit, len(b.Commits)+b.Earlier, commits)
		for _, cm := range b.Commits {
			fmt.Fprintf(a.stdout, "  %.12s %s\n", cm.ID, cm.Subject)
		}
		if b.Earlier > 0 {
			fmt.Fprintf(a.stdout, "  … %d earlier\n", b.Earlier)
		}
	}
	for _, f := range c.Files {
		lines := ""
		switch {
		case f.Added != nil:
			lines = fmt.Sprintf(" (+%d -%d)", *f.Added, *f.Removed)
		case f.Binary:
			lines = " (binary)"
		case f.Filtered:
			lines = " (filtered)"
		}
		how := f.Status
		if c.Base != nil {
			how = cmp.Or(f.Since, " ") + " " + f.Status
		}
		fmt.Fprintf(a.stdout, "%-2s %s%s\n", how, f.Path, lines)
	}
	if c.Truncated {
		fmt.Fprintln(a.stdout, "(and more)")
	}
	return ExitOK
}

// cmdDirs shows where an agent may start: the directories sessions ran in
// lately, the agents this computer has and the templates set, or a
// directory's subdirectories, with the repository it is in. It reads the
// log, the file system, git and tmag's PATH, and keeps nothing.
func (a *app) cmdDirs(args []string) int {
	fs := flag.NewFlagSet("dirs", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) > 1 {
		err = errors.New("expected at most one directory")
	}
	if err != nil {
		return a.usageError("dirs", err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	if len(pos) == 1 {
		d, err := query.ListDir(ctx, pos[0])
		switch {
		case query.IsUsage(err):
			return a.usageError("dirs", err)
		case err != nil:
			return a.failOn("dirs", "", err)
		}
		if a.json {
			a.emit(map[string]any{"dir": d})
			return ExitOK
		}
		fmt.Fprintln(a.stdout, d.Path+repoNote(d.Repo))
		for _, s := range d.Dirs {
			mark := ""
			if s.Repo {
				mark = " (git)"
			}
			fmt.Fprintf(a.stdout, "  %s/%s\n", s.Name, mark)
		}
		if d.Truncated {
			fmt.Fprintln(a.stdout, "  (and more)")
		}
		return ExitOK
	}
	v, w, err := query.Load(ctx, a.store())
	if err != nil {
		return a.fail("dirs", err)
	}
	p, err := query.ListPlaces(ctx, a.log, v, w)
	if err != nil {
		return a.fail("dirs", err)
	}
	if a.json {
		a.emit(map[string]any{"places": p})
		return ExitOK
	}
	if p.Home != "" {
		fmt.Fprintf(a.stdout, "home %s\n", p.Home)
	}
	for _, r := range p.Recent {
		fmt.Fprintf(a.stdout, "%s%s\n", r.Dir, repoNote(r.Repo))
	}
	for _, ag := range p.Agents {
		fmt.Fprintf(a.stdout, "agent %s\n", ag.Name)
	}
	for _, t := range p.Templates {
		missing := ""
		if t.Missing {
			missing = ", missing"
		}
		fmt.Fprintf(a.stdout, "template %s (%s%s)\n", t.Name, t.Agent, missing)
	}
	return ExitOK
}

// repoNote says which branch of a repository a directory is on, if any.
func repoNote(r *query.Repo) string {
	switch {
	case r == nil:
		return ""
	case r.Branch == "":
		return " (git, detached)"
	}
	return " (git " + r.Branch + ")"
}

func (a *app) cmdInterrupt(args []string) int {
	fs := flag.NewFlagSet("interrupt", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) != 1 {
		err = errors.New("expected one target")
	}
	if err != nil {
		return a.usageError("interrupt", err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	d, err := query.Interrupt(ctx, a.log, pos[0])
	if err != nil {
		return a.failOn("interrupt", pos[0], err)
	}
	a.reportDelivery("interrupted", d)
	return ExitOK
}

func (a *app) cmdWait(args []string) int {
	fs := flag.NewFlagSet("wait", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	states := fs.String("for", "idle,blocked", "")
	timeout := fs.Duration("timeout", 30*time.Minute, "")
	asked := fs.Bool("asked", false, "")
	all := fs.Bool("all", false, "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) == 0 && !*asked {
		err = errors.New("expected a target, or --asked")
	}
	want := splitList(*states)
	for _, s := range want {
		if s != adapter.Idle && s != adapter.Blocked && s != adapter.Working {
			err = fmt.Errorf("unknown state %q", s)
		}
	}
	if err != nil {
		return a.usageError("wait", err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	ctx, cancelTimeout := context.WithTimeout(ctx, *timeout)
	defer cancelTimeout()
	if len(pos) == 1 && !*asked {
		s, err := a.shown(ctx, pos[0], *timeout)
		if err != nil {
			return a.failOn("wait", pos[0], err)
		}
		return a.awaitAndReportContext(ctx, "wait", pos[0], s, 0, query.WaitOptions{States: want}, *timeout)
	}
	return a.waitMany(ctx, pos, want, *asked, *all, *timeout)
}

// waitMany waits on several sessions: those pos names, for one of want, and
// with asked those that owe the caller an answer, until they settle it or
// need the person. It reports each one that got there, any of them or all.
func (a *app) waitMany(ctx context.Context, pos, want []string, asked, all bool, timeout time.Duration) int {
	v, w, err := query.Load(ctx, a.store())
	if err != nil {
		return a.fail("wait", err)
	}
	var awaited []query.Awaited
	for _, target := range pos {
		t, err := query.Resolve(ctx, v, target)
		if err == nil && t.Session == nil {
			err = errUnshown
		}
		if err != nil {
			return a.failOn("wait", target, err)
		}
		awaited = append(awaited, query.Awaited{Session: *t.Session, States: want})
	}
	if asked {
		caller, err := v.Caller(ctx, w)
		if err != nil {
			return a.fail("wait", err)
		}
		owing, err := query.Owing(v, caller)
		if err != nil {
			return a.fail("wait", err)
		}
		if len(owing) == 0 && len(awaited) == 0 {
			return a.fail("wait", errNothingOwed)
		}
		awaited = append(awaited, owing...)
	}
	reached, err := query.WaitMany(ctx, a.store(), awaited, all)
	if errors.Is(err, context.DeadlineExceeded) {
		err = fmt.Errorf("%w after %s: %d of %d got there", errTimeout, timeout, len(reached), len(awaited))
	}
	if err != nil {
		return a.fail("wait", err)
	}
	if a.json {
		a.emit(map[string]any{"reached": reached})
		return ExitOK
	}
	name := a.names()
	for _, r := range reached {
		state := describe(r.State, r.Kind)
		switch {
		case r.Ended:
			state = "ended"
		case r.Settled:
			state = "settled, " + state
		}
		fmt.Fprintf(a.stdout, "%s %s\n", name(r.Session.ID), state)
	}
	return ExitOK
}

// errUnshown refuses a pane among several targets that shows no session
// yet: a wait for one pane alone waits for its session.
var errUnshown = errors.New("it shows no session yet: wait for it alone, then name it again")

// errNothingOwed reports a wait --asked with nothing owed to its caller.
var errNothingOwed = errors.New("no agent owes you an answer: wait --asked waits for those you asked with send --reply or send --wait")

// shown is the session target names. A pane that shows none yet, its agent
// just started there or not yet running, is waited on until it shows one,
// within ctx.
func (a *app) shown(ctx context.Context, target string, timeout time.Duration) (query.Session, error) {
	v, _, err := query.Load(ctx, a.store())
	if err != nil {
		return query.Session{}, err
	}
	t, err := query.Resolve(ctx, v, target)
	var ref eventlog.PaneRef
	switch {
	case err == nil && t.Session != nil:
		return *t.Session, nil
	case err == nil:
		ref = eventlog.PaneRef{Server: t.Pane.Server, ID: t.Pane.ID}
	case errors.Is(err, query.ErrNotFound), errors.Is(err, query.ErrUnlisted):
		// A pane whose agent does not run yet, or whose server did not list
		// it this time.
		var perr error
		if ref, perr = query.PaneOf(ctx, v, target); perr != nil {
			return query.Session{}, err
		}
	default:
		return query.Session{}, err
	}
	s, err := query.WaitShown(ctx, a.store(), ref)
	if errors.Is(err, context.DeadlineExceeded) {
		err = notShown{fmt.Errorf("%w after %s: %s shows no session tmag can prove", errTimeout, timeout, target)}
	}
	return s, err
}

func (a *app) awaitAndReport(cmd, target string, s query.Session, sent int64, o query.WaitOptions, timeout time.Duration) int {
	ctx, cancel := a.signalContext()
	defer cancel()
	return a.awaitAndReportContext(ctx, cmd, target, s, sent, o, timeout)
}

// awaitAndReportContext waits for s as o says and reports the state it
// reached; cmd and target are the command and the target as typed, and sent
// the event of the prompt send delivered, for a failure to report.
func (a *app) awaitAndReportContext(ctx context.Context, cmd, target string, s query.Session, sent int64, o query.WaitOptions, timeout time.Duration) int {
	ctx, cancelTimeout := context.WithTimeout(ctx, timeout)
	defer cancelTimeout()
	rec, err := query.Wait(ctx, a.store(), s, o)
	switch {
	case errors.Is(err, query.ErrNoTurn):
		// Delivered, but the agent started no turn (a slash command, say).
		a.reportWait(s, rec.State(), rec.Kind(), rec.Turn, false)
		return ExitOK
	case errors.Is(err, context.DeadlineExceeded):
		err = fmt.Errorf("%w after %s waiting for %s", errTimeout, timeout, strings.Join(o.States, "|"))
	}
	if err != nil {
		if cmd == "send" {
			err = delivered{fmt.Errorf("prompt delivered at seq %d; subsequent outcome unknown, do not repeat delivery: %w", sent, err)}
		}
		return a.failOn(cmd, target, err)
	}
	turn := rec.Turn
	if !o.Sent.IsZero() && (s.Agent == proc.Pi || s.Agent == proc.OMP) {
		if rec.Confirmed == nil || !rec.Confirmed.Sent.Equal(o.Sent) {
			return a.failOn(cmd, target, delivered{fmt.Errorf("prompt delivered at seq %d; its turn could not be confirmed, do not repeat delivery", sent)})
		}
		turn = rec.Confirmed.Turn
		if turn != rec.Turn {
			fmt.Fprintf(a.stderr, "a later input changed the latest turn; read the original turn with tmag read %s --turn %s\n", s.ID, turn)
		}
	}
	a.reportWait(s, rec.State(), rec.Kind(), turn, true)
	return ExitOK
}

func (a *app) reportWait(s query.Session, state, kind, turn string, started bool) {
	if a.json {
		a.emit(map[string]any{"id": s.ID, "state": state, "kind": kind, "turn": turn, "started": started})
		return
	}
	state = describe(state, kind)
	if !started {
		state += " (no turn started)"
	}
	fmt.Fprintf(a.stdout, "%s %s\n", a.names()(s.ID), state)
}

// deliveryDoc is where a verb went, as --json gives it.
func deliveryDoc(d query.Delivery) map[string]any {
	doc := receiptDoc(d)
	doc["session"], doc["pane"] = d.Session, d.Pane
	return doc
}

func receiptDoc(d query.Delivery) map[string]any {
	doc := map[string]any{"via": d.Via, "seq": d.Seq}
	if d.Via == "inbox" && d.Session.Agent == proc.Claude {
		doc["receipt"] = "inbox_read"
		if d.DefaultHold {
			doc["default_hold"] = true
		}
	}
	return doc
}

// reportDelivery prints where a verb went.
func (a *app) reportDelivery(what string, d query.Delivery) {
	if a.json {
		a.emit(deliveryDoc(d))
	} else {
		where := d.Via
		if d.Pane != nil {
			where = paneName(tmux.DefaultServer().Socket, d.Pane.Server, d.Pane.ID)
		}
		who := d.Session.ID
		switch {
		case who != "":
			who = a.names()(who)
		case d.Pane != nil:
			who = d.Pane.Agent
		}
		fmt.Fprintf(a.stdout, "%s %s (%s) seq %d\n", what, who, where, d.Seq)
	}
	a.reportInbox(d)
}

// The inbox has no acknowledgement of delivery to the model. Even an
// explicit refusal by policy closes the socket successfully.
func (a *app) reportInbox(d query.Delivery) {
	if d.Via != "inbox" || d.Session.Agent != proc.Claude {
		return
	}
	fmt.Fprintln(a.stderr, "Claude Code read the inbox message. Its inbound policy may hold or drop it.")
	if d.DefaultHold {
		fmt.Fprintln(a.stderr, "The default policy requires the person's approval for these permission classes.")
	}
}
