package cli

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
	"github.com/ChrAlpha/tmux-agent-experience/internal/transcript"
)

// nextPrefix starts the line after an error that says what to do next.
const nextPrefix = "next: "

// delivered marks an error that ended a command after it delivered a
// prompt: whatever went wrong, the prompt must not be sent again.
type delivered struct{ err error }

func (e delivered) Error() string { return e.err.Error() }
func (e delivered) Unwrap() error { return e.err }

// undelivered marks an error that proves nothing was delivered, so the same
// command may run again.
type undelivered struct{ err error }

func (e undelivered) Error() string { return e.err.Error() }
func (e undelivered) Unwrap() error { return e.err }

// notShown marks a wait that ran out while its pane still showed no session.
type notShown struct{ err error }

func (e notShown) Error() string { return e.err.Error() }
func (e notShown) Unwrap() error { return e.err }

// next says what to do after err ended cmd on target, for the outcomes a
// person or an agent meets when working with another agent or running tmag
// in a sandbox, and a person meets starting tmag serve; "" when the error
// says it all, including
// whenever it cannot tell whether a prompt was delivered. It is printed to
// stderr only, so JSON documents keep their contract, and teaching it there
// keeps it out of the skill: an agent reads it only when it meets the outcome.
func next(cmd, target string, err error) string {
	if target == "" {
		target = "ID"
	}
	if errors.As(err, new(elsewhere)) {
		return fmt.Sprintf("nothing was done: run the same tmag %s outside the sandbox, in the process table its tmux server runs in", cmd)
	}
	var started *query.StartedError
	if errors.As(err, &started) {
		return afterStart(started)
	}
	var missing *query.MissingError
	if errors.As(err, &missing) {
		return afterMissing(missing)
	}
	var inUse addrInUse
	if errors.As(err, &inUse) {
		if inUse.tmag {
			return "if it is the one you want, clients reach it there; otherwise stop it where it runs, or give this one another port with --addr 127.0.0.1:PORT (prefix + M-r takes its flags from @tmag-serve)"
		}
		return "give tmag serve another port with --addr 127.0.0.1:PORT (prefix + M-r takes its flags from @tmag-serve)"
	}
	if errors.As(err, new(notLoopback)) {
		return "keep --addr on 127.0.0.1, and reach it from elsewhere through an encrypted tunnel or reverse proxy named with --host"
	}
	var notTaken *query.NotTakenError
	if errors.As(err, &notTaken) {
		return fmt.Sprintf("nothing was delivered: run the same tmag %s again", cmd)
	}
	if errors.As(err, new(delivered)) {
		if errors.Is(err, query.ErrEnded) {
			return "the prompt arrived, but its session ended: tmag list shows the agents that run"
		}
		return fmt.Sprintf("the prompt arrived and what became of it is unknown: run tmag wait %s --for idle,blocked, then tmag read %s --last; do not send the prompt again", target, target)
	}
	if errors.As(err, new(undelivered)) {
		return fmt.Sprintf("nothing was delivered: run the same tmag %s again", cmd)
	}
	if errors.As(err, new(*query.UnshownError)) {
		return fmt.Sprintf("an agent shows its session from its first hook: tmag wait %s --for idle waits for it, then try once more; tmag list shows what runs there", target)
	}
	var noClient *query.NoClientError
	if errors.As(err, &noClient) {
		return fmt.Sprintf("attach a terminal to that server (tmux -S %s attach), then run the same tmag jump again", tmux.Quote(noClient.Server))
	}
	var refused *query.RefusedError
	if errors.As(err, &refused) {
		return nextAfterRefusal(cmd, target, refused.Reason)
	}
	switch {
	case errors.Is(err, errUnshown):
		return fmt.Sprintf("tmag wait %s --for idle waits until it shows its session", target)
	case errors.As(err, new(notShownStart)):
		return fmt.Sprintf("its window stays: see what holds it with tmag read %s --lines 40. An agent at a trust dialog or a login waits for the person, who answers it there or with tmag keys; Codex in its shared daemon shows its session only with the thread-id title item", target)
	case errors.Is(err, query.ErrNoWindow):
		return "run tmag start in a tmux pane: the agent's window opens beside it"
	case errors.As(err, new(*query.DeadError)):
		return "tmux keeps its pane, dead, with what it printed, for the person to see in that window"
	case errors.Is(err, query.ErrClosed):
		return "what it printed went with its window: only the person can turn on tmux's remain-on-exit, which keeps such a pane, dead, with what it printed"
	case errors.As(err, new(notShown)):
		return "it still shows no session: tmag list shows what runs there. An agent at a trust dialog waits for the person; Codex shows its session from its first prompt, and in its shared daemon only with the thread-id title item"
	case cmd == "wait" && (errors.Is(err, errTimeout) || errors.Is(err, context.DeadlineExceeded)):
		return "the state did not come in time: run the same tmag wait again"
	case errors.Is(err, query.ErrUnlisted):
		return fmt.Sprintf("nothing was done: run the same tmag %s again", cmd)
	case errors.Is(err, query.ErrTurnNotHeld):
		return fmt.Sprintf("tmag read %s --turns %d lists its last turns by id, and with --before ID those before one", target, transcript.MaxTurns)
	case errors.Is(err, query.ErrEnded), errors.Is(err, query.ErrNotFound):
		return "tmag list shows the agents that run"
	case errors.Is(err, query.ErrAmbiguous):
		return "name it by a longer id or by its pane, as tmag list shows them"
	case errors.Is(err, query.ErrNoRepository) && strings.HasPrefix(target, "--dir="):
		return ""
	case errors.Is(err, query.ErrNoRepository):
		return "its directory is in no git repository: tmag read shows what its pane shows"
	case errors.Is(err, query.ErrNoBase):
		return "name a branch, tag or commit of its repository: git branch in its directory lists the branches"
	case errors.Is(err, query.ErrNoPatch):
		return fmt.Sprintf("tmag changes %s lists the files that changed; git diff in its directory shows what tmag does not", target)
	case errors.Is(err, query.ErrNoReply):
		return fmt.Sprintf("see what its pane shows with tmag read %s", target)
	}
	return ""
}

// afterStart says what to do after a start whose agent started and whose
// prompt then failed: never start it again, which starts another.
func afterStart(e *query.StartedError) string {
	id := e.Session.ID // a command to run names the session whole
	var notTaken *query.NotTakenError
	var refused *query.RefusedError
	switch {
	case errors.Is(e.Err, query.ErrEnded):
		return fmt.Sprintf("it started as %s and has ended: its window, if it stays, shows why, and tmag list shows the agents that run", id)
	case errors.Is(e.Err, query.ErrNotGiven) || errors.As(e.Err, &notTaken) || errors.As(e.Err, &refused):
		return fmt.Sprintf("it runs as %s, and has not been given the prompt: give it with tmag send %s -, asking as you did", id, id)
	case errors.Is(e.Err, query.ErrUnlogged):
		return fmt.Sprintf("it runs as %s: tmag list shows it", id)
	}
	return fmt.Sprintf("it runs as %s, and what became of the prompt is unknown: run tmag wait %s --for idle,blocked, then tmag read %s --last; do not send the prompt again", id, id, id)
}

// afterMissing says what to do after a start whose program the window
// would not find: what tmag dirs lists, and what only the person can do
// about the PATH, or the template.
func afterMissing(e *query.MissingError) string {
	fix := fmt.Sprintf("put %s on that PATH", e.Program)
	if filepath.IsAbs(e.Program) {
		fix = fmt.Sprintf("put %s at %s", e.Agent, e.Program)
	}
	if e.Template != "" {
		fix += fmt.Sprintf(", or set %s%s to a command this computer has", query.TemplateOption, e.Template)
	}
	has := "tmag dirs lists no agent on this computer"
	if len(e.Found) > 0 {
		has = "tmag dirs lists the agents this computer has: " + strings.Join(e.Found, ", ")
	}
	return has + "; only the person can " + fix
}

// nextAfterRefusal says what to do after a refusal, which delivers nothing:
// every refusal reason has an answer, which TestEveryRefusalSaysWhatNext
// checks.
func nextAfterRefusal(cmd, target, reason string) string {
	switch reason {
	case query.RefuseBusy:
		if cmd == "interrupt" {
			return fmt.Sprintf("it was just interrupted and has not reported since: tmag wait %s --for idle shows when it stops", target)
		}
		if cmd == "send" || cmd == "reply" {
			return fmt.Sprintf("try once more in a few seconds, or wait until it is idle with tmag wait %s --for idle", target)
		}
		return fmt.Sprintf("wait until it is idle with tmag wait %s --for idle, then try once more", target)
	case query.RefuseSubagent:
		return fmt.Sprintf("wait until it is idle with tmag wait %s --for idle, then try once more", target)
	case query.RefuseChanged:
		if cmd == "keys" {
			return fmt.Sprintf("see what it shows now with tmag read %s --lines 40 --json, and type again for that screen", target)
		}
		return "run tmag list and decide again"
	case query.RefuseIdle:
		return "nothing to do: it runs no turn"
	case query.RefuseUnbound:
		return "nothing tmag can prove reaches it: tmag list shows what it shows, and the person can act in the agent"
	case query.RefuseBackground:
		return "only the person can reach it: its agent must hold its terminal's foreground"
	case query.RefuseUnsupported:
		return "only the person can do this, in the agent itself"
	case query.RefuseSelf:
		return "this is your own session: use another agent's id from tmag list"
	case query.RefuseAgent:
		switch cmd {
		case "keys":
			return "only the person types into a pane: talk to the agent with tmag send"
		case "start":
			return "only the person picks in an agent's resume picker: start a new session without --resume"
		case "jump":
			return "only the person moves their terminal: tell them which session to look at, by the id tmag list shows"
		}
		return "only the person can decide this"
	case query.RefuseUnasked:
		return fmt.Sprintf("answer an ask of send --wait in your final message; to tell %s something it did not ask for, use tmag send %s -", target, target)
	case query.RefuseCycle:
		return fmt.Sprintf("ask it with tmag send %s --reply - instead, which does not hold your turn, and finish your turn", target)
	case query.RefuseDepth:
		return "do the work yourself, or tell the person what needs another agent"
	case query.RefuseOwing:
		return fmt.Sprintf("ask another agent, or wait for %s's answers with tmag wait %s --for idle", target, target)
	}
	return ""
}
