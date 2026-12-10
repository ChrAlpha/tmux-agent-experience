package query

import (
	"context"
	"fmt"
	"os"
	"slices"
	"strings"
	"unicode"

	"github.com/ChrAlpha/tmux-agent-experience/internal/attach"
	"github.com/ChrAlpha/tmux-agent-experience/internal/auth"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// Caller is who runs this tmag command, as far as the process table proves
// it: the pane it runs in, and the agent whose tool runs it. A person, a
// script or a remote client has no By.
type Caller struct {
	Credential string            `json:"credential,omitempty"`
	Pane       *eventlog.PaneRef `json:"pane,omitempty"`
	By         *eventlog.Actor   `json:"by,omitempty"`
	// shared are the sessions a declared agent's process runs when it runs
	// several and By names none: any of them may be the caller's own.
	shared []string
}

// sessionVars are the variables each agent sets for the commands its tools
// run, naming the session (for Codex, the thread, and for Antigravity CLI,
// the conversation: a subagent's own) whose call runs them. They are no evidence of their own, as no environment is:
// they only tell apart the sessions of an agent process the caller is
// proven to descend from.
var sessionVars = map[string]string{
	proc.Claude: "CLAUDE_CODE_SESSION_ID",
	proc.Codex:  "CODEX_THREAD_ID",
	proc.Pi:     "PI_SESSION_ID",
	proc.OMP:    "PI_SESSION_ID",
	proc.Agy:    "ANTIGRAVITY_CONVERSATION_ID",
}

// Caller identifies the process running this command in the world v was
// built from. It reads which programs the person counts as agents from the
// world's servers, and fails when a server cannot tell: a caller it could
// not tell from the person would pass for them.
func (v View) Caller(ctx context.Context, w *attach.World) (Caller, error) {
	counted, err := countedAgents(ctx, w)
	if err != nil {
		return Caller{}, err
	}
	return identify(v, w, os.Getpid(), os.Getenv, counted), nil
}

// AgentsOption names the programs the person counts as agents, which tmag
// neither knows nor hears from: an agent that adapted nothing, whose
// commands would otherwise pass for the person's.
const AgentsOption = "@tmag-agents"

// countedAgents are the programs @tmag-agents names on any of the world's
// servers, those that did not list their panes included.
func countedAgents(ctx context.Context, w *attach.World) ([]string, error) {
	var values []string
	seen := map[string]bool{}
	servers := slices.Clone(w.Unlisted)
	for _, p := range w.Panes {
		servers = append(servers, p.Server)
	}
	for _, socket := range servers {
		if seen[socket] {
			continue
		}
		seen[socket] = true
		v, err := (tmux.Server{Socket: socket}).Option(ctx, AgentsOption)
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", AgentsOption, err)
		}
		values = append(values, v)
	}
	return parseAgents(values...), nil
}

// parseAgents are the programs values of @tmag-agents name, separated by
// spaces or commas: each a name a declared agent may have.
func parseAgents(values ...string) []string {
	var out []string
	for _, v := range values {
		for _, name := range strings.FieldsFunc(v, func(r rune) bool { return r == ',' || unicode.IsSpace(r) }) {
			if proc.Declarable(name) && !slices.Contains(out, name) {
				out = append(out, name)
			}
		}
	}
	return out
}

// identify finds who process pid is. Its pane is the one whose process tree
// holds it outside any agent service. It is an agent's when an agent client
// or service is among its ancestors: one tmag knows by its program, a
// declared agent's host its hooks proved, or a program counted as an agent
// (@tmag-agents). Its session is one of those the nearest such process that
// hosts sessions runs: the one the agent's variable names, or else the only
// one. A counted program hosts none, and ends the search: what runs below it
// is its own, never an agent's above it. Anything else leaves the session
// unknown; a declared agent, which names its session in no variable, then
// shares every session its process runs with the caller.
func identify(v View, w *attach.World, pid int, getenv func(string) string, counted []string) Caller {
	var c Caller
	if p, ok := w.Enclosing(pid); ok {
		c.Pane = &eventlog.PaneRef{Server: p.Server, ID: p.ID}
	}
	for _, a := range w.Proc.Ancestors(pid) {
		p, ok := w.Proc.Get(a)
		if !ok {
			continue
		}
		kind := proc.ServiceKind(p)
		if kind == "" {
			kind = proc.AgentKind(p)
		}
		if kind == "" {
			kind = declaredHost(v, p)
		}
		if kind == "" && len(counted) > 0 && slices.Contains(counted, proc.ProgramName(p)) {
			// A counted program hosts no session: what runs below it is its
			// own, whatever agent runs above it.
			if c.By == nil {
				c.By = &eventlog.Actor{Agent: proc.ProgramName(p)}
			}
			break
		}
		if kind == "" {
			continue
		}
		if c.By == nil {
			c.By = &eventlog.Actor{Agent: kind}
		}
		var hosted []session.Record
		for _, r := range v.records {
			if r.Agent == kind && r.Host.PID == p.PID && r.Host.Start == p.Start {
				hosted = append(hosted, r)
			}
		}
		if len(hosted) == 0 {
			continue // a sandbox helper, say, between the tool and its agent
		}
		c.By = &eventlog.Actor{Agent: kind}
		named := getenv(sessionVars[kind])
		for _, r := range hosted {
			switch {
			case named == "" && len(hosted) == 1, named == r.ID:
				c.By.Session = r.ID
			case named != "" && r.ShowsSubagent(named):
				c.By.Session, c.By.Subagent = r.ID, named
			}
		}
		if c.By.Session == "" && proc.Declarable(kind) {
			for _, r := range hosted {
				c.shared = append(c.shared, r.ID)
			}
		}
		break
	}
	return c
}

// declaredHost is the declared agent whose host p is, as its live sessions
// record it, or "". A declared agent is its process, not its program's
// name, which any process may share.
func declaredHost(v View, p proc.Process) string {
	for _, r := range v.records {
		if r.Host.PID == p.PID && r.Host.Start != "" && r.Host.Start == p.Start && proc.Declarable(r.Agent) {
			return r.Agent
		}
	}
	return ""
}

// Is reports whether the caller is s's own agent.
func (c Caller) Is(s Session) bool {
	return c.By != nil && c.By.Session != "" && c.By.Agent == s.Agent && c.By.Session == s.ID
}

// selfGate refuses a verb a session's own agent turns on itself: its turn is
// the one running the command, or may be, as one of the sessions a declared
// agent's process runs that tmag cannot tell apart.
func (c Caller) selfGate(s Session, verb string) error {
	switch {
	case c.Is(s):
		return &RefusedError{RefuseSelf, fmt.Sprintf("%s is the session running this command; an agent does not %s itself", s.ID, verb)}
	case c.By != nil && c.By.Agent == s.Agent && slices.Contains(c.shared, s.ID):
		return &RefusedError{RefuseSelf, fmt.Sprintf("%s runs in the process running this command, beside its other sessions, and may be the one running it; an agent does not %s itself", s.ID, verb)}
	}
	return nil
}

// stamp records where an event's verb came from.
func (c Caller) stamp(ev *eventlog.Event) { ev.From, ev.By, ev.Credential = c.Pane, c.By, c.Credential }

// WithOwner carries an authenticated HTTP admission into the common control
// path. CLI callers still derive their identity from the process table.
type ownerKey struct{}

func WithOwner(ctx context.Context, grant auth.Grant) context.Context {
	return context.WithValue(ctx, ownerKey{}, grant)
}
func callerFor(ctx context.Context, v View, w *attach.World) (Caller, error) {
	if g, ok := ctx.Value(ownerKey{}).(auth.Grant); ok && g.ID() != "" {
		return Caller{Credential: g.ID()}, nil
	}
	return v.Caller(ctx, w)
}

// OwnerGrant returns only the previously authenticated grant carried by ctx.
func OwnerGrant(ctx context.Context) auth.Grant {
	g, _ := ctx.Value(ownerKey{}).(auth.Grant)
	return g
}
