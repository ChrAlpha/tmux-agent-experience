// Package cli implements the tmag command line.
package cli

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/contextio"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/hook"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
	"github.com/ChrAlpha/tmux-agent-experience/internal/version"
)

// Exit codes.
const (
	ExitOK      = 0
	ExitError   = 1
	ExitUsage   = 2
	ExitRefused = 3
	ExitTimeout = 4
)

const usage = `tmag — agent awareness for tmux

Usage:
  tmag list     [--mine] [--json [--calls]]    agents in all tmux panes, or those tied to you;
                                               with the tool calls each runs and its pane's title
  tmag inspect  <target> [--json] [--events N] one agent, its open requests, the tool calls it
                                               runs and its recent events
  tmag watch    [--since SEQ]                  JSON lines: snapshot, then events
  tmag read     <target> [--lines N | --last | --turns N [--before ID] | --turn ID] [--json]
                                               recent pane output, the agent's last reply, its last
                                               turns or those before one, or any of them whole
  tmag changes  <target> | --dir DIR [--base REF] [--file PATH] [--json]
                                               what the agent's directory, or DIR, changed against HEAD,
                                               or since it left REF, with its commits; or a file's patch
  tmag dirs     [DIR] [--json]                 where an agent may start: recent directories, the
                                               agents installed and templates, or a directory's
                                               subdirectories
  tmag send     <target> [--wait | --reply] [--timeout D] [--json] [text | -]
                                               deliver a prompt now, or wait for its turn
  tmag reply    <target> [--timeout D] [--json] [text | -]
                                               answer an agent that asked for a reply
  tmag start    <agent|template> [--dir D] [--worktree BRANCH] [--name NAME] [--wait | --reply] [--timeout D] [--json] [text | -]
                <agent|template> --resume [--dir D] [--name NAME] [--json]
                                               start an agent in a window beside this pane, or
                                               open its picker of the sessions to resume there
  tmag interrupt <target> [--json]             stop the agent's running turn
  tmag keys     <target> --screen DIGEST [--text TEXT] [KEY...] [--json]
                                               type into a pane that shows the screen you read
                                               (keys: Enter Escape Tab BTab Up Down Left Right
                                               Home End PPage NPage Space BSpace DC C-c C-d
                                               C-a C-e C-u C-w C-l, and a character of !-~)
  tmag request  <target> <request> [--json]    what an open request asks
  tmag answer   <target> <request> allow|deny [--message M] [--answers JSON] [--json]
                                               decide an open request
  tmag wait     [<target>...] [--asked] [--all] [--for STATES] [--timeout D] [--json]
                                               wait for a state (default idle,blocked), or for
                                               the agents you asked to answer; any, or --all
  tmag status   [--tmux] [--server S]          one-line summary for the status line
  tmag prune    [--server S]                   reconcile panes with the sessions
  tmag jump     [--client C] [--server S] [--from %N] [--json]
                                               go to the agent waiting longest
                <target> [--client C] [--json] show the person the target's pane, on the
                                               client they used last
  tmag notify   [--json]                       send a test alert through @tmag-notify
  tmag serve    [--addr ADDR] [--host HOST]... [--origin ORIGIN]... [--page DIR]
                                               local HTTP API, and the page in DIR, until stopped
  tmag auth     issue|pair LABEL [--ttl D] [--json]
                list [--json] | revoke ID|--all [--json]
                                               manage owner client credentials
  tmag setup    [--yes] [--dry-run] [--agent claude|codex|pi|omp|agy]
                                               install or update the agent plugins
  tmag doctor   [--json]                       check the installation
  tmag uninstall [--purge]                     print removal steps; --purge clears tmag state
  tmag hook     <claude|codex|pi|omp|agy|PROGRAM>
                                               agent hook entry point (reads stdin)
  tmag answer-hook <claude>                    Claude's PermissionRequest hook: waits for answer
  tmag version

Targets: an agent id or unique prefix (>= 4 chars); the exact name of a window
in your tmux session, or of a session; any target-pane tmux takes on the
current server (%N, work:1.0, {last}); or SERVER:%N where SERVER is a tmux
socket name or path. wait on a pane lasts until its agent shows a session, as
one started there a moment ago does from its first hook.

Exit codes: 0 ok, 1 error, 2 usage, 3 refused by the safety gate, 4 timeout.
`

// app carries process-wide dependencies so commands stay testable.
type app struct {
	ctx       context.Context
	stdin     io.Reader
	stdout    io.Writer
	stderr    io.Writer
	log       *eventlog.Log
	json      bool
	setup     context.Context
	setupDone func()
	// started is when the process began, for a slow hook report; zero in
	// in-process callers.
	started time.Time
	// startShown bounds how long a start waits for its agent to show its
	// session; 0 leaves it to the start's --timeout.
	startShown time.Duration
}

// Main runs tmag with the given arguments (without the program name).
func Main(args []string) int {
	ctx, stop := signalContext()
	defer stop()
	a := &app{ctx: ctx, stdin: os.Stdin, stdout: os.Stdout, stderr: os.Stderr, started: time.Now()}
	if len(args) > 0 && (args[0] == "hook" || args[0] == "answer-hook") {
		// Process containment belongs only to this CLI entry point. Cooperative
		// work stops early enough to close pipes, reap helpers and release locks.
		cutoff := time.AfterFunc(hook.Deadline, func() { os.Exit(ExitOK) })
		defer cutoff.Stop()
		setup, cancel := context.WithTimeout(ctx, hook.Deadline-250*time.Millisecond)
		defer cancel()
		a.setup = setup
		a.setupDone = func() { cutoff.Reset(answerWindow); cancel() }
		// A signal also has a final fail-open bound if a filesystem syscall
		// cannot cooperate. No reusable function or HTTP handler exits a process.
		returned := make(chan struct{})
		defer close(returned)
		endSignal := context.AfterFunc(ctx, func() {
			timer := time.NewTimer(250 * time.Millisecond)
			defer timer.Stop()
			select {
			case <-returned:
			case <-timer.C:
				os.Exit(ExitOK)
			}
		})
		defer endSignal()
		input, err := contextio.Own(setup, os.Stdin)
		if err != nil {
			return ExitOK
		}
		defer input.Close()
		a.stdin = input
	} else {
		defer endOnSecondSignal()()
	}
	if len(args) == 0 || stateless[args[0]] {
		return a.run(args)
	}
	// Hooks run where their agents run them, and fail open.
	if a.setup == nil {
		if err := sameTable(ctx, os.Getenv("TMUX"), proc.Find, tmux.Server.PID); err != nil {
			return a.fail(args[0], err)
		}
	}
	// In hook invocations the budget and final cutoff already cover realm
	// discovery, including its filesystem accesses.
	discovery := ctx
	if a.setup != nil {
		discovery = a.setup
	}
	dir, err := eventlog.DefaultDir(discovery)
	if err != nil {
		if a.setup != nil {
			return ExitOK
		}
		fmt.Fprintf(a.stderr, "tmag: state directory: %v\n", err)
		return ExitError
	}
	a.log = eventlog.Open(dir)
	return a.run(args)
}

// stateless are the commands that read no state, and need no state
// directory found.
var stateless = map[string]bool{"version": true, "--version": true, "-V": true, "help": true, "--help": true, "-h": true}

// elsewhere is the error of a command that runs in another process table
// than its tmux server: a sandbox's, say, in which an agent runs its tools.
// tmag proves who runs a command, and finds its state directory, from the
// process table (query.Caller, proc.Realm), and in that one it can prove
// neither an agent nor the person.
type elsewhere struct {
	socket string // the server's socket, when the server named its pid
	server int    // the server's pid, as it or else $TMUX named it
}

func (e elsewhere) Error() string {
	server := fmt.Sprintf("$TMUX names tmux server pid %d", e.server)
	if e.socket != "" {
		server = fmt.Sprintf("the tmux server at %s runs as pid %d", e.socket, e.server)
	}
	return server + ", which this process table does not show running tmux: tmag runs in another process table than its tmux server, a sandbox's say, where it can prove neither an agent nor the person"
}

// sameTable fails with elsewhere when the tmux server that tmuxEnv's socket
// reaches, $TMUX as tmux gives it to the processes of its panes, runs as a
// pid that find, reading this process table, does not show running tmux.
// The pid $TMUX names passes when find shows it running tmux, without a
// word to the server; otherwise the server, asked, names its own, as $TMUX
// may have outlived the server that wrote it while its socket reaches
// another. A server that does not answer, as none does where no tmux runs
// for the command, leaves the pid $TMUX names. A refusal only takes away,
// so either word suffices; no pid named at all, or a table find cannot
// read, refuses nothing, and leaves the command to meet what it can.
func sameTable(ctx context.Context, tmuxEnv string, find func(context.Context, int) (proc.Process, bool, error), ask func(tmux.Server, context.Context) (int, error)) error {
	if tmuxEnv == "" {
		return nil
	}
	named, ok := tmux.ServerPIDFromEnv(tmuxEnv)
	if ok {
		if p, shown, err := find(ctx, named); err == nil && shown && p.Tmux() {
			return nil
		}
	}
	server := tmux.Server{Socket: tmux.SocketFromEnv(tmuxEnv)}
	e := elsewhere{server: named}
	if pid, err := ask(server, ctx); err == nil {
		e = elsewhere{socket: server.Socket, server: pid}
	} else if !ok {
		return nil
	}
	if p, shown, err := find(ctx, e.server); err == nil && (!shown || !p.Tmux()) {
		return e
	}
	return nil
}

// endOnSecondSignal ends the process as a second signal ends any program.
// The first cancels the command's context, which a command blocked in a
// system call, on a terminal's input say, cannot heed.
func endOnSecondSignal() (stop func()) {
	signals := []os.Signal{os.Interrupt, syscall.SIGTERM, syscall.SIGHUP}
	ch := make(chan os.Signal, 2)
	signal.Notify(ch, signals...)
	done := make(chan struct{})
	go func() {
		for first := true; ; first = false {
			select {
			case sig := <-ch:
				if first {
					continue
				}
				signal.Reset(signals...)
				if s, ok := sig.(syscall.Signal); ok {
					_ = syscall.Kill(os.Getpid(), s)
				}
				return
			case <-done:
				return
			}
		}
	}()
	return func() { signal.Stop(ch); close(done) }
}

func (a *app) run(args []string) int {
	if len(args) == 0 {
		fmt.Fprint(a.stderr, usage)
		return ExitUsage
	}
	cmd, rest := args[0], args[1:]
	switch cmd {
	case "hook":
		return a.cmdHook(rest)
	case "list", "ls":
		return a.cmdList(rest)
	case "inspect":
		return a.cmdInspect(rest)
	case "watch":
		return a.cmdWatch(rest)
	case "read":
		return a.cmdRead(rest)
	case "send":
		return a.cmdSend(rest)
	case "reply":
		return a.cmdReply(rest)
	case "start":
		return a.cmdStart(rest)
	case "interrupt":
		return a.cmdInterrupt(rest)
	case "keys":
		return a.cmdKeys(rest)
	case "changes":
		return a.cmdChanges(rest)
	case "dirs":
		return a.cmdDirs(rest)
	case "answer":
		return a.cmdAnswer(rest)
	case "request":
		return a.cmdRequest(rest)
	case "answer-hook":
		return a.cmdAnswerHook(rest)
	case "wait":
		return a.cmdWait(rest)
	case "status":
		return a.cmdStatus(rest)
	case "prune":
		return a.cmdPrune(rest)
	case "jump":
		return a.cmdJump(rest)
	case "notify":
		return a.cmdNotify(rest)
	case "auth":
		return a.cmdAuth(rest)
	case "serve":
		return a.cmdServe(rest)
	case "setup":
		return a.cmdSetup(rest)
	case "doctor":
		return a.cmdDoctor(rest)
	case "uninstall":
		return a.cmdUninstall(rest)
	case "version", "--version", "-V":
		fmt.Fprintf(a.stdout, "tmag %s (%s)\n", version.Version, version.Schema)
		return ExitOK
	case "help", "--help", "-h":
		fmt.Fprint(a.stdout, usage)
		return ExitOK
	}
	fmt.Fprintf(a.stderr, "tmag: unknown command %q\n\n%s", cmd, usage)
	return ExitUsage
}

// parse parses flags interleaved with positional arguments. Everything after a
// literal "--" is positional.
func parse(fs *flag.FlagSet, args []string) ([]string, error) {
	fs.SetOutput(io.Discard)
	var tail []string
	for i, arg := range args {
		if arg == "--" {
			args, tail = args[:i], args[i+1:]
			break
		}
	}
	var pos []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		rest := fs.Args()
		if len(rest) == 0 {
			return append(pos, tail...), nil
		}
		pos = append(pos, rest[0])
		args = rest[1:]
	}
}

// usageError reports err, which cmd's options or arguments caused, then what
// to do next when there is something to say beyond the error (next).
func (a *app) usageError(cmd string, err error) int {
	if a.json {
		a.emit(map[string]any{"error": map[string]string{"code": "usage", "message": err.Error()}})
	}
	fmt.Fprintf(a.stderr, "tmag %s: %v\n", cmd, err)
	if n := next(cmd, "", err); n != "" {
		fmt.Fprintf(a.stderr, "%s%s\n", nextPrefix, n)
	}
	return ExitUsage
}

// fail reports err and returns the matching exit code.
func (a *app) fail(cmd string, err error) int { return a.failOn(cmd, "", err) }

// failOn reports err from cmd on target, then what to do next when there is
// something to say (next), and returns the matching exit code.
func (a *app) failOn(cmd, target string, err error) int {
	code, exit := "error", ExitError
	var record *session.RecordError
	var refused *query.RefusedError
	switch {
	case errors.As(err, &record):
		code = "records_unavailable"
	case errors.As(err, &refused):
		code, exit = "refused:"+refused.Reason, ExitRefused
	case errors.Is(err, errTimeout), errors.Is(err, context.DeadlineExceeded):
		code, exit = "timeout", ExitTimeout
	case errors.Is(err, query.ErrMarker):
		code, exit = "usage", ExitUsage
	case errors.Is(err, query.ErrNoReply):
		code = "no_reply"
	case errors.Is(err, query.ErrNotFound), errors.Is(err, query.ErrNotDir):
		code = "not_found"
	case errors.Is(err, query.ErrNoPatch):
		code = "no_patch"
	case errors.Is(err, query.ErrNoRepository):
		code = "no_repository"
	case errors.Is(err, query.ErrNoBase):
		code = "no_base"
	case errors.Is(err, query.ErrAmbiguous):
		code = "ambiguous"
	case errors.Is(err, query.ErrEnded):
		code = "ended"
	}
	if a.json {
		doc := map[string]any{"error": map[string]string{"code": code, "message": err.Error()}}
		var started *query.StartedError
		if errors.As(err, &started) {
			doc["started"] = started.Session // the agent runs: starting it again starts another
		}
		var notShown *query.NotShownError
		if errors.As(err, &notShown) {
			doc["pane"] = notShown.Pane // its window stays: what holds it shows there
		}
		a.emit(doc)
	}
	fmt.Fprintf(a.stderr, "tmag %s: %v\n", cmd, err)
	if n := next(cmd, target, err); n != "" {
		fmt.Fprintf(a.stderr, "%s%s\n", nextPrefix, n)
	}
	return exit
}

var errTimeout = errors.New("timed out")

// emit writes one JSON document carrying the contract schema.
func (a *app) emit(fields map[string]any) {
	doc := map[string]any{"schema": version.Schema}
	for k, v := range fields {
		doc[k] = v
	}
	enc := json.NewEncoder(a.stdout)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(doc)
}

// idNames names sessions in text output as a target resolves them, among
// the sessions of ids: each by the shortest prefix of at least 8 characters
// that no other of them shares. A Codex id begins with its time, so the ids
// of Codex sessions started within a minute share their first 8.
func idNames(ids []string) func(string) string {
	return func(id string) string {
		n := min(8, len(id))
		for _, other := range ids {
			if other == id {
				continue
			}
			common := 0
			for common < len(id) && common < len(other) && id[common] == other[common] {
				common++
			}
			n = max(n, min(common+1, len(id)))
		}
		return id[:n]
	}
}

// names is idNames among the sessions that run now, which targets resolve
// among; it names each session whole when it cannot read them.
func (a *app) names() func(string) string {
	ctx, cancel := a.signalContext()
	defer cancel()
	ids, err := query.SessionIDs(ctx, a.store())
	if err != nil {
		return func(id string) string { return id }
	}
	return idNames(ids)
}

func splitList(s string) []string {
	var out []string
	for _, f := range strings.Split(s, ",") {
		if f = strings.TrimSpace(f); f != "" {
			out = append(out, f)
		}
	}
	return out
}
