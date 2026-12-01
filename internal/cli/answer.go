package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"sync"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/answer"
	"github.com/ChrAlpha/tmux-agent-experience/internal/attach"
	"github.com/ChrAlpha/tmux-agent-experience/internal/contextio"
	"github.com/ChrAlpha/tmux-agent-experience/internal/hook"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

func (a *app) cmdRequest(args []string) int {
	fs := flag.NewFlagSet("request", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) != 2 {
		err = errors.New("expected a target and a request id")
	}
	if err != nil {
		return a.usageError("request", err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	asked, err := query.Show(ctx, a.log, pos[0], pos[1])
	if err != nil {
		return a.failOn("request", pos[0], err)
	}
	if a.json {
		a.emit(map[string]any{"session": asked.Session, "request": asked.Request, "tool": asked.Tool, "input": asked.Input})
		return ExitOK
	}
	fmt.Fprintf(a.stdout, "%s %s asks: %s\n", a.names()(asked.Session.ID), asked.Request.Kind, asked.Tool)
	var pretty bytes.Buffer
	if json.Indent(&pretty, asked.Input, "", "  ") == nil {
		fmt.Fprintln(a.stdout, pretty.String())
	}
	return ExitOK
}

func (a *app) cmdAnswer(args []string) int {
	fs := flag.NewFlagSet("answer", flag.ContinueOnError)
	fs.BoolVar(&a.json, "json", false, "")
	message := fs.String("message", "", "")
	answers := fs.String("answers", "", "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) != 3 {
		err = errors.New("expected a target, a request id, and allow or deny")
	}
	d := answer.Decision{Message: *message}
	if err == nil {
		d.Behavior = pos[2]
		if d.Behavior != answer.Allow && d.Behavior != answer.Deny {
			err = fmt.Errorf("decision %q is neither allow nor deny", d.Behavior)
		}
	}
	if err == nil && *answers != "" {
		if jerr := json.Unmarshal([]byte(*answers), &d.Answers); jerr != nil {
			err = fmt.Errorf("--answers takes a JSON object of question text to chosen label: %w", jerr)
		}
	}
	if err != nil {
		return a.usageError("answer", err)
	}
	ctx, cancel := a.signalContext()
	defer cancel()
	dl, err := query.Answer(ctx, a.log, pos[0], pos[1], d)
	if err != nil {
		if errors.Is(err, answer.ErrInvalid) {
			return a.usageError("answer", err)
		}
		return a.failOn("answer", pos[0], err)
	}
	a.reportDelivery("answered", dl)
	return ExitOK
}

// answerWindow is how long an answer hook waits at most: as long as a dialog
// may stay up, since the hook leaves as soon as its dialog closed or its
// agent is gone (watchDialog). It is ten seconds less than the hour its
// plugin's timeout gives it, which Claude Code honours past its 600 s
// default, so that it leaves on its own terms.
const answerWindow = 3590 * time.Second

// dialogPoll is how often an answer hook looks again, while it waits, at what
// may end its dialog without a decision through tmag: its request, Claude
// Code's status file, and its agent's process. The status turns within about
// 100 ms of the last open dialog closing, so the request closes within about
// a third of a second of that; a look reads two small files and, on Linux,
// one process.
const dialogPoll = 250 * time.Millisecond

// cmdAnswerHook is Claude Code's PermissionRequest hook. It applies the event
// as `tmag hook` does, naming the prompt it opens, then waits for `tmag
// answer` while the agent's own dialog is on screen, and as long as it is:
// Claude Code reports to no hook a dialog the person answers in the agent,
// and lets the hooks run on after a Yes. Like `tmag hook` it always exits 0;
// it prints a decision delivered by `tmag answer` and nothing else, and on
// any failure, close, timeout or signal prints nothing, leaving the decision
// to the dialog.
func (a *app) cmdAnswerHook(args []string) int {
	if len(args) != 1 || args[0] != proc.Claude {
		fmt.Fprintln(a.stderr, "usage: tmag answer-hook claude")
		return ExitOK
	}
	if err := failOpen(a.answerHook); err != nil {
		a.recordHookError(args[0], err)
	}
	return ExitOK
}

// failOpen runs f and returns its error, a panic in it included: an answer
// hook exits 0 and prints nothing, whichever of its goroutines fails.
func failOpen(f func() error) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("answer hook panic: %v", r)
		}
	}()
	return f()
}

func (a *app) answerHook() (err error) {
	// A signal ends the wait from the start: whatever the hook has opened is
	// closed on the way out, and nothing is printed.
	began := time.Now()
	start := a.startedAt()
	waited := false
	defer func() {
		// Only the setup counts for an answer hook: its wait for a decision is
		// long by design.
		if err == nil && !waited {
			a.recordHookSlow(proc.Claude, start)
		}
	}()
	ctx, stop := a.signalContext()
	defer stop()
	setup, finish := a.hookContext()
	defer finish()
	data, err := contextio.ReadAtMost(a.stdin, 64<<20)
	if err != nil {
		return err
	}
	in := hook.Input{Agent: proc.Claude, Payload: bytes.NewReader(data), Log: a.log, PID: os.Getpid()}
	quick, cancel := context.WithTimeout(setup, time.Second)
	enabled := answer.Mode(quick) != answer.Off
	cancel()
	if !enabled {
		return hook.Run(setup, in)
	}
	var p struct {
		SessionID string          `json:"session_id"`
		ToolName  string          `json:"tool_name"`
		ToolInput json.RawMessage `json:"tool_input"`
	}
	if err := json.Unmarshal(data, &p); err != nil {
		return hook.Run(setup, in)
	}
	in.Request = session.NewRequestID()
	ln, err := answer.Listen(setup, a.log.Dir, in.Request)
	if err != nil {
		in.Request = ""
		return errors.Join(err, hook.Run(setup, in))
	}
	defer ln.Close()
	if err := hook.Run(setup, in); err != nil || ctx.Err() != nil {
		return err
	}
	// Wait only for a prompt the session now names this way.
	rec, ok, err := (session.Store{Dir: a.log.Dir}).Get(setup, proc.Claude, p.SessionID)
	if err != nil || !ok {
		return err
	}
	if _, open := rec.Request(in.Request); !open {
		return nil
	}
	if err := setup.Err(); err != nil {
		return err
	}
	// Setup is over at this boundary; the decision wait that follows is long by
	// design and never counts towards a slow report.
	a.recordHookSlow(proc.Claude, start)
	if a.setupDone != nil {
		a.setupDone()
	}
	waited = true
	ctx, cancel = context.WithTimeout(ctx, answerWindow-250*time.Millisecond)
	defer cancel()
	writer := a.stdout
	if f, ok := writer.(*os.File); ok {
		owned, err := contextio.Own(ctx, f)
		if err != nil {
			return err
		}
		defer owned.Close()
		writer = owned
	}
	// The wait ends with a decision, or once the watch returns: the dialog is
	// over without one, or the watch panicked, which like any failure leaves
	// the decision to the dialog.
	wait, leave := context.WithCancel(ctx)
	defer leave()
	var watching sync.WaitGroup
	var failed error
	watching.Go(func() {
		defer leave()
		failed = failOpen(func() error { return a.watchDialog(wait, rec, in.Request, began) })
	})
	answer.Wait(wait, ln, answer.Asked{Tool: p.ToolName, Input: p.ToolInput}, func(out []byte) error {
		if err := wait.Err(); err != nil {
			return err
		}
		_, err := writer.Write(out)
		return err
	})
	leave()
	watching.Wait()
	return failed
}

// watchDialog looks every dialogPoll, while an answer hook waits for a
// decision, at what ends its dialog without one, and returns once something
// did: its request closed elsewhere or its session ended, its agent's process
// is gone, or Claude Code's status file proves that no dialog of its main
// agent is up since the hook began. Then it first closes the request with
// what the status proves, under the session's lock (attach.Env.CloseDialog).
// A file it cannot read, or that proves nothing, changes nothing. watched is
// the session as the hook found it once it named the request id. It returns
// once the dialog is over or ctx ended, with the first failure it met.
func (a *app) watchDialog(ctx context.Context, watched session.Record, id string, began time.Time) (failed error) {
	env := attach.Env{Log: a.log, Store: a.store()}
	tick := time.NewTicker(dialogPoll)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return failed
		case <-tick.C:
		}
		look, cancel := context.WithTimeout(ctx, hook.Deadline)
		cur, closed, err := env.CloseDialog(look, watched, id, began)
		gone := proc.Gone(look, watched.Host.PID, watched.Host.Start)
		cancel()
		if ctx.Err() != nil {
			return failed
		}
		_, open := cur.Request(id)
		switch {
		case closed, err == nil && !open:
			return errors.Join(failed, err)
		case err != nil && failed == nil:
			failed = err
		}
		if gone {
			return failed
		}
	}
}
