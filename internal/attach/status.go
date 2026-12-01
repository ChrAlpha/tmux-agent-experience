package attach

import (
	"context"
	"slices"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/claudestatus"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// Claude Code reports to no hook a turn the person interrupted, nor a
// permission dialog they answered in the agent; the status file it writes
// for each session shows both (package claudestatus). What the file proves
// is applied under the session's lock, against the record and the file as
// they are then, and logged as an event of tmag's own: Idle when the turn is
// over, Working when a dialog closed and the turn goes on.

// FromStatus applies to a session r what its Claude status file proves that
// no hook reported (StatusLocked). The file is read, if there is one, before
// the session's lock and again under it, against the record as it is then.
// A change is projected onto the session's proven attachments after the
// session lock is released. r becomes the session as stored.
func (env Env) FromStatus(ctx context.Context, w *World, r *session.Record) error {
	ids, ok := unreported(*r)
	if !ok || proves(ctx, *r, ids, r.LastHookAt) == "" {
		return nil
	}
	var next session.Record
	changed := false
	err := env.Store.Lock(ctx, r.Agent, r.ID, func() error {
		cur, ok, err := env.Store.Get(ctx, r.Agent, r.ID)
		if err != nil || !ok {
			return err
		}
		next, changed, err = env.StatusLocked(ctx, cur)
		if err != nil || !changed {
			return err
		}
		*r = next
		return nil
	})
	if err != nil || !changed {
		return err
	}
	return env.ProjectAttached(ctx, w, next)
}

// StatusLocked applies to rec, read under its session's lock, what its
// Claude status file proves after its last hook contact: a turn no request
// holds ends once the file says idle, as an interrupt leaves it, and the
// dialogs of a session only its main agent's requests block close once the
// file says busy, the turn going on, or idle, the turn over. That is what
// remains of a dialog answered in the agent whose answer hook Claude Code
// ended, or that no hook waited beside. A session a subagent's request
// blocks is left to its hooks. It returns the session as stored and whether
// it changed. The caller holds the session's lock; this takes no other lock
// before it and does not project.
func (env Env) StatusLocked(ctx context.Context, rec session.Record) (session.Record, bool, error) {
	ids, ok := unreported(rec)
	if !ok {
		return rec, false, nil
	}
	return env.settleLocked(ctx, rec, ids, rec.LastHookAt)
}

// unreported says whether rec is a Claude session its status file may show
// to have changed while no hook reported it, and the requests whose dialogs
// the file may show closed: none for a turn no request holds, and every
// request of a session only its main agent's requests block.
func unreported(rec session.Record) ([]string, bool) {
	switch {
	case rec.Agent != proc.Claude || rec.StatusFile == "":
		return nil, false
	case len(rec.Requests) > 0:
		if !mainOnly(rec.Requests) {
			return nil, false
		}
		ids := make([]string, len(rec.Requests))
		for i, q := range rec.Requests {
			ids[i] = q.ID
		}
		return ids, true
	}
	return nil, rec.Main == adapter.Working
}

// proves returns what rec's status file proves of rec since after, when that
// changes rec, whose requests ids it may close: Idle ends any turn, and Busy
// closes requests. A file that cannot be read, that says nothing which
// changes rec, or that rec's host did not write as it runs now, proves
// nothing: a file a process left behind is no proof. The host is read only
// once the file says something.
func proves(ctx context.Context, rec session.Record, ids []string, after time.Time) string {
	s, err := claudestatus.Read(ctx, rec.StatusFile)
	if err != nil {
		return ""
	}
	says := s.Says(rec.ID, after)
	changes := says == claudestatus.Idle || says == claudestatus.Busy && len(ids) > 0
	if !changes || !s.WrittenBy(ctx, rec.Host.PID, rec.Host.Start) {
		return ""
	}
	return says
}

// CloseDialog closes request id of the Claude session watched once the
// session's status file proves that the request's dialog closed after began,
// when the request's answer hook began to wait beside it. watched is the
// session as that hook found it: the request must still be open, its main
// agent's beside only its main agent's, and the session still run by the
// process that ran it then. A session that reads otherwise, or a file that
// proves nothing, is left alone. The file is read before the session's lock
// and again under it, against the record as it is then, and a change is
// projected onto the panes the record lists once the lock is released. It
// returns the session as stored, the zero Record once it ended, and whether
// it closed the request.
func (env Env) CloseDialog(ctx context.Context, watched session.Record, id string, began time.Time) (session.Record, bool, error) {
	cur, ok, err := env.Store.Get(ctx, watched.Agent, watched.ID)
	if err != nil || !ok || !dialogOf(cur, watched, id) || proves(ctx, cur, []string{id}, began) == "" {
		return cur, false, err
	}
	closed := false
	err = env.Store.Lock(ctx, watched.Agent, watched.ID, func() error {
		rec, ok, err := env.Store.Get(ctx, watched.Agent, watched.ID)
		cur = rec
		if err != nil || !ok || !dialogOf(rec, watched, id) {
			return err
		}
		cur, closed, err = env.settleLocked(ctx, rec, []string{id}, began)
		return err
	})
	if err != nil || !closed {
		return cur, false, err
	}
	_, _, err = env.Project(ctx, cur)
	return cur, true, err
}

// dialogOf reports whether rec, read again of the session watched, still
// holds request id open as its main agent's, beside only its main agent's,
// and is run by the same process with the same status file.
func dialogOf(rec, watched session.Record, id string) bool {
	q, open := rec.Request(id)
	return open && q.Prompt.Agent == "" && mainOnly(rec.Requests) && rec.Host == watched.Host && rec.StatusFile == watched.StatusFile
}

// mainOnly reports whether every request of reqs is the main agent's. A
// subagent's dialog shows nowhere in Claude Code's status file, which says
// busy while one is up, so the file proves nothing of a session one of whose
// subagents waits on the person: closing on it would close a dialog still up.
func mainOnly(reqs []session.Request) bool {
	return !slices.ContainsFunc(reqs, func(q session.Request) bool { return q.Prompt.Agent != "" })
}

// settleLocked applies to rec, read under its session's lock, what its
// Claude status file proves since after (proves) of the dialogs of the main
// agent's requests ids, none for a turn no request holds. Idle ends the turn
// as an interrupt does, and every request and call of the main agent with
// it, logged as Idle; Busy closes the requests ids while the turn goes on,
// logged as Working. It returns the session as stored and whether it
// changed. The caller holds the session's lock; this takes no other lock
// and does not project.
func (env Env) settleLocked(ctx context.Context, rec session.Record, ids []string, after time.Time) (session.Record, bool, error) {
	if rec.Agent != proc.Claude || rec.StatusFile == "" {
		return rec, false, nil
	}
	now := time.Now()
	next, ev := rec, eventlog.Event{Cwd: rec.Cwd}
	switch proves(ctx, rec, ids, after) {
	case claudestatus.Idle:
		next, _ = session.Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: rec.Turn, Synthetic: true}, now)
		ev.Event = eventlog.Idle
	case claudestatus.Busy:
		for _, id := range ids {
			next, _ = session.Apply(next, adapter.Transition{Action: adapter.Answer, Request: id, Synthetic: true}, now)
		}
		ev.Event = eventlog.Working
	}
	if ev.Event == "" || next.Same(rec) {
		return rec, false, nil
	}
	// Once decided, the change lands in its record and then in the log,
	// whatever ends ctx meanwhile: Claude Code ends an answer hook as it
	// writes the status that closes the hook's dialog, in either order.
	save, cancel := context.WithTimeout(context.WithoutCancel(ctx), saveBudget)
	defer cancel()
	if err := env.Store.Save(save, env.Log, rec, next, ev); err != nil {
		return rec, false, err
	}
	return next, true, nil
}

// saveBudget bounds the save of a change a status file proved, once it is
// decided.
const saveBudget = time.Second

// ProjectAttached rewrites the projection of every proven attachment of rec.
// It runs after the session lock: Show takes each pane's lock first and
// reads the record afresh, preserving the pane-before-session lock order.
func (env Env) ProjectAttached(ctx context.Context, w *World, rec session.Record) error {
	if w == nil || w.Proc == nil {
		return nil
	}
	for _, s := range w.Attached(rec) {
		if err := env.Show(ctx, s.Client.Pane, s.Attachment); err != nil {
			return err
		}
	}
	return nil
}
