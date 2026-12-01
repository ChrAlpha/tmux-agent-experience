// Package notify runs the person's @tmag-notify command for an alert, the
// change a hook rings a pane's bell for, so that it reaches them away from
// the terminal too; and it starts what settles a session's end: telling the
// agents it owed a reply that none will come.
package notify

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/helper"
	"github.com/ChrAlpha/tmux-agent-experience/internal/lockfile"
)

// Option is the tmux option holding the person's command.
const Option = "@tmag-notify"

// AlertOption is the tmux option naming, separated by commas, the kinds of
// alert that ring a pane's bell and run the command: blocked,finished as the
// tmux plugin sets it unless the person set another, and none when it is
// off or unset.
const AlertOption = "@tmag-alert"

// Kinds of alert: hooks raise Blocked when an agent starts waiting for the
// person and Finished when a turn ends (see hook.Alert), and tmag notify
// raises Test.
const (
	Blocked  = "blocked"
	Finished = "finished"
	Test     = "test"
)

// Kinds are the kinds of alert hooks raise, which AlertOption names.
var Kinds = []string{Blocked, Finished}

// Names reports whether alerts, a value of AlertOption, names the kind of
// alert.
func Names(alerts, kind string) bool {
	for _, name := range strings.Split(alerts, ",") {
		if strings.TrimSpace(name) == kind {
			return true
		}
	}
	return false
}

// Tells reports whether a tmux server whose Option is command and whose
// AlertOption is alerts tells the person of alerts away from the terminal:
// it sets a command, and names a kind of alert hooks run it for.
func Tells(command, alerts string) bool {
	return command != "" && slices.ContainsFunc(Kinds, func(kind string) bool { return Names(alerts, kind) })
}

// Timeout bounds one run of the command.
const Timeout = 20 * time.Second

// Present is how recently the person must have typed into a tmux client to
// count as being at the terminal, where the bell reaches them instead.
const Present = time.Minute

// commandVar carries the command from a hook to the process that runs it.
const commandVar = "TMAG_NOTIFY_COMMAND"

// maxOutput bounds how much of the command's output is kept for a report.
const maxOutput = 4 << 10

// Alert is one change worth telling the person about. It holds ids, states,
// names and paths: never a prompt, a reply or a tool's input.
type Alert struct {
	Kind        string // blocked, finished or test
	Agent       string
	Session     string
	State       string
	StateKind   string
	Request     string // the request the session waits on, when blocked
	RequestKind string
	Tool        string
	Cwd         string
	Target      string // the pane that shows the session, as session:window.pane
	Host        string
}

// Title is a notification title for the alert.
func (a Alert) Title() string {
	switch a.Kind {
	case Blocked:
		switch a.RequestKind {
		case "question":
			return a.Agent + " has a question"
		case "plan":
			return a.Agent + " has a plan for you"
		}
		return a.Agent + " needs your approval"
	case Finished:
		if a.StateKind == "error" {
			return a.Agent + " stopped on an error"
		}
		return a.Agent + " finished"
	}
	return "tmag test"
}

// Message is a notification body for the alert: what and where.
func (a Alert) Message() string {
	var parts []string
	if a.Kind == Test {
		parts = append(parts, "a test alert from tmag notify")
	}
	if a.Tool != "" {
		parts = append(parts, a.Tool)
	}
	if a.Cwd != "" {
		parts = append(parts, filepath.Base(a.Cwd))
	}
	for _, s := range []string{a.Target, a.Host} {
		if s != "" {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, " · ")
}

// Env is the alert as the variables the command gets.
func (a Alert) Env() []string {
	return []string{
		"TMAG_ALERT=" + a.Kind,
		"TMAG_TITLE=" + a.Title(),
		"TMAG_MESSAGE=" + a.Message(),
		"TMAG_AGENT=" + a.Agent,
		"TMAG_SESSION=" + a.Session,
		"TMAG_STATE=" + a.State,
		"TMAG_KIND=" + a.StateKind,
		"TMAG_REQUEST=" + a.Request,
		"TMAG_TOOL=" + a.Tool,
		"TMAG_CWD=" + a.Cwd,
		"TMAG_TARGET=" + a.Target,
		"TMAG_HOST=" + a.Host,
	}
}

// Start runs command for the alert in a detached `bin notify --alert`, which
// gives up after Timeout, and returns at once: a hook must not wait for the
// network. The process leaves the hook's session, so an agent that ends its
// hook's process group does not end it.
func Start(bin, command string, a Alert) error {
	cmd := exec.Command(bin, "notify", "--alert")
	cmd.Env = append(append(os.Environ(), a.Env()...), commandVar+"="+command)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }() // reaped, should the hook outlive it
	return nil
}

// Ended starts, detached, `tmag notify --ended SEQ` for the end tmag logged
// at seq, and returns at once: whoever ended the session, a hook among
// them, does not wait for what that end leaves to settle (see query.Ending).
func Ended(seq int64) error {
	bin, err := os.Executable()
	if err != nil {
		return fmt.Errorf("notify --ended: %w", err)
	}
	cmd := exec.Command(bin, "notify", "--ended", strconv.FormatInt(seq, 10))
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("notify --ended: %w", err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// FromEnv splits the environment Start gave a process into the command and
// the environment to run it in.
func FromEnv(environ []string) (command string, env []string) {
	env = make([]string, 0, len(environ))
	for _, kv := range environ {
		if v, ok := strings.CutPrefix(kv, commandVar+"="); ok {
			command = v
			continue
		}
		env = append(env, kv)
	}
	return command, env
}

// ErrTimeout is a command that did not finish in time; it was ended.
var ErrTimeout = errors.New("@tmag-notify did not finish within " + Timeout.String())

// Executions bounds external commands, not detached launcher processes.
const Executions = 4

var ErrLimit = errors.New("notification execution limit reached")

// Run runs command with sh in env until it exits and its output closes, or
// the budget ends, and returns that output, capped: a part it left running
// with the output open, as `curl … &` does, is waited for, and what it writes
// kept. Its process group and inherited slot end together.
func Run(parent context.Context, root, command string, env []string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(parent, Timeout)
	defer cancel()
	var lease *lockfile.Held
	for i := range Executions {
		held, err := lockfile.Acquire(ctx, filepath.Join(root, fmt.Sprintf("notify-%d.lock", i)), false)
		if errors.Is(err, lockfile.ErrBusy) {
			continue
		}
		if err != nil {
			return nil, err
		}
		lease = held
		break
	}
	if lease == nil {
		return nil, ErrLimit
	}
	defer lease.Close()
	cmd := helper.Command(ctx, "/bin/sh", "-c", command)
	cmd.Env = env
	cmd.ExtraFiles = []*os.File{lease.File()}
	out := &capped{}
	cmd.Stdout, cmd.Stderr = out, out
	err := cmd.Run()
	if ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		err = ErrTimeout
		if parent.Err() != nil {
			err = errors.Join(err, parent.Err())
		}
	}
	return out.buf.Bytes(), err
}

// RunAlert is `tmag notify --alert`: the process Start began. It runs the
// command it was given and describes a failure for hook.log.
func RunAlert(root string, environ []string) error {
	command, env := FromEnv(environ)
	if command == "" {
		return errors.New("notify --alert: no command")
	}
	ctx, cancel := context.WithTimeout(context.Background(), Timeout)
	defer cancel()
	_, err := Run(ctx, root, command, env)
	if err != nil {
		return fmt.Errorf("%s: %w", Option, err)
	}
	return nil
}

// capped keeps the first maxOutput bytes written to it. Its buffer is a
// field: io.Copy would fill an embedded one through its ReadFrom, past Write.
type capped struct{ buf bytes.Buffer }

func (c *capped) Write(p []byte) (int, error) {
	if room := maxOutput - c.buf.Len(); room > 0 {
		c.buf.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}
