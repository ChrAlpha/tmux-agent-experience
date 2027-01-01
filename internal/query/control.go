package query

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/attach"
	"github.com/ChrAlpha/tmux-agent-experience/internal/driver"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// Refusal reasons of the control verbs.
const (
	RefuseUnbound     = "unbound"     // no pane proves it shows the session
	RefuseBusy        = "busy"        // the session is not idle, or tmag just acted on it
	RefuseIdle        = "idle"        // the session runs no turn to interrupt
	RefuseBackground  = "background"  // the agent does not hold its terminal
	RefuseSubagent    = "subagent"    // the pane shows a subagent, which takes no input
	RefuseChanged     = "changed"     // the target changed between check and delivery
	RefuseUnsupported = "unsupported" // no channel carries the verb to this session
	RefuseSelf        = "self"        // the session's own agent runs the command
	RefuseAgent       = "agent"       // an agent answers only when @tmag-answer lets agents
	RefuseUnasked     = "unasked"     // a reply to a session that asked for none
	RefuseCycle       = "cycle"       // a wait for a session that waits for the caller
	RefuseDepth       = "depth"       // an ask that passes work on further than @tmag-peer-depth
	RefuseOwing       = "owing"       // an ask of a session that owes as many answers as it may
)

// RefusedError is returned when a verb's safety gate rejects delivery.
type RefusedError struct {
	Reason string
	Detail string
}

func (e *RefusedError) Error() string { return fmt.Sprintf("refused (%s): %s", e.Reason, e.Detail) }

// Delivery is where a verb went.
type Delivery struct {
	Session Session
	Pane    *Pane  // the pane typed into; nil for other channels
	Via     string // the channel (see package driver)
	Seq     int64  // the event logged for it
	// DefaultHold predicts approval under Claude's default inbound policy.
	// A socket close says nothing about the actual policy or its decision.
	DefaultHold bool
	// Sent is the mark whose confirmation identifies a Pi or oh-my-pi
	// prompt after another user entry has replaced it.
	Sent time.Time
	// Turn is the turn the delivery started, when its channel names it: the
	// Codex daemon's turn/start does.
	Turn string
}

// prepare stores what the world proves, so that an attachment checked
// afterwards is one the pane's lock guards, and returns the view and who
// runs the verb.
func prepare(ctx context.Context, log *eventlog.Log) (View, Caller, error) {
	v, _, c, err := prepareWorld(ctx, log)
	return v, c, err
}

// prepareWorld is prepare, with the world the view was built from.
func prepareWorld(ctx context.Context, log *eventlog.Log) (View, *attach.World, Caller, error) {
	store := session.Store{Dir: log.Dir}
	w, err := attach.Load(ctx)
	if err != nil {
		return View{}, nil, Caller{}, err
	}
	if err := attach.Reconcile(ctx, attach.Env{Log: log, Store: store}, w); err != nil {
		return View{}, nil, Caller{}, err
	}
	v, w, err := Load(ctx, store)
	if err != nil {
		return View{}, nil, Caller{}, err
	}
	c, err := callerFor(ctx, v, w)
	if err != nil {
		return View{}, nil, Caller{}, err
	}
	return v, w, c, nil
}

// controlled resolves target to the session a verb acts on and the pane it
// named, if any.
func controlled(ctx context.Context, v View, target string) (Session, *Pane, error) {
	t, err := Resolve(ctx, v, target)
	if err != nil {
		return Session{}, nil, err
	}
	if t.Session == nil {
		return Session{}, nil, unshown(*t.Pane)
	}
	return *t.Session, t.Pane, nil
}

// UnshownError refuses, unbound, a verb on a pane whose agent shows no
// session tmag can prove: one started a moment ago shows it from its first
// hook.
type UnshownError struct{ refusal *RefusedError }

func unshown(p Pane) *UnshownError {
	return &UnshownError{&RefusedError{RefuseUnbound, fmt.Sprintf("%s in %s shows no session tmag can prove", p.Agent, p.ID)}}
}

func (e *UnshownError) Error() string { return e.refusal.Error() }
func (e *UnshownError) Unwrap() error { return e.refusal }

func unsupported(s Session, verb string) error {
	return &RefusedError{RefuseUnsupported, fmt.Sprintf("no channel carries %s to %s %s (%s)", verb, s.Agent, s.ID, runtimeName(s.Runtime))}
}

func runtimeName(r string) string {
	if r == "" {
		return "runtime unknown"
	}
	return r
}

// paneOf is the one pane that shows s: the target's, or the only one.
func paneOf(s Session, named *Pane, v View) (Pane, error) {
	if named != nil {
		return *named, nil
	}
	switch len(s.Panes) {
	case 0:
		return Pane{}, &RefusedError{RefuseUnbound, fmt.Sprintf("no pane shows %s", s.ID)}
	case 1:
		if p, ok := findPane(v, s.Panes[0].Server, s.Panes[0].ID); ok {
			return p, nil
		}
		return Pane{}, &RefusedError{RefuseUnbound, fmt.Sprintf("no pane shows %s", s.ID)}
	}
	return Pane{}, fmt.Errorf("%w: %s is shown by %d panes; name one", ErrAmbiguous, s.ID, len(s.Panes))
}

// stateGate checks that a session is in a state a verb acts on.
type stateGate func(rec session.Record, now time.Time) error

// gateOf runs gate on the session s as the view read it.
func gateOf(v View, s Session, gate stateGate) error {
	rec, ok := v.record(s.Agent, s.ID)
	if !ok {
		return sessionEnded(s.ID)
	}
	return gate(rec, time.Now())
}

// BeforePaneLock, when a test sets it, runs after preparation and before a
// pane verb takes its locks. It stages a state change between the first and
// the locked gate; production never sets it.
var BeforePaneLock func()

// paneVerb is a verb typed into a pane, under the pane's lock and the
// session's, with the session as stored.
type paneVerb struct {
	// plan decides, publishing nothing, what the verb marks on the session
	// before it is typed, the event reporting it, and what the delivery
	// makes of the session when the agent does not report it (nil
	// otherwise).
	plan func(s Session, p Pane, rec session.Record) (mark session.Record, ev eventlog.Event, after *session.Record)
	// press types the verb.
	press func(ctx context.Context, s Session, p Pane) error
}

// throughPane delivers a verb through the one pane that shows s. The gate:
// the pane proves it shows the session (process or title-id), shows its main
// agent, the agent holds the terminal's foreground, and the session passes
// the verb's own gate. The pane is proven again under its lock, then the
// session's record gated again under the session's, right before typing,
// and the event is logged before the locks are released: the session's hooks
// wait for the same session lock, so what the verb causes is logged after it.
// The session's lock covers its record and the keys, not the world's proof.
func throughPane(ctx context.Context, log *eventlog.Log, v View, s Session, named *Pane, gate stateGate, verb paneVerb) (Delivery, error) {
	p, err := paneOf(s, named, v)
	if err != nil {
		return Delivery{}, err
	}
	if err := paneGate(s, p, v); err != nil {
		return Delivery{}, err
	}
	if err := gateOf(v, s, gate); err != nil {
		return Delivery{}, err
	}
	store := session.Store{Dir: log.Dir}
	var d Delivery
	var settled session.Record
	native := false
	if BeforePaneLock != nil {
		BeforePaneLock()
	}
	err = attach.Lock(ctx, log.Dir, p.Server, p.ID, func() error {
		// Again, against a fresh world: the agent may have exited or switched
		// threads since. The pane's attachment changes only under its lock.
		fresh, _, err := Load(ctx, store)
		if err != nil {
			return err
		}
		fp, ok := findPane(fresh, p.Server, p.ID)
		if !ok || fp.Session != s.ID || fp.Agent != s.Agent || !stored(fresh, fp) {
			return &RefusedError{RefuseChanged, fmt.Sprintf("%s no longer shows %s", p.ID, s.ID)}
		}
		if err := paneGate(s, fp, fresh); err != nil {
			return err
		}
		return store.Lock(ctx, s.Agent, s.ID, func() error {
			// Again, against fresh state: the agent may have started a turn or
			// received another prompt since. What its native status proved
			// meanwhile, a turn over or a dialog closed, is applied and logged
			// here, before the gate reads the session again.
			rec, ok, err := store.Get(ctx, s.Agent, s.ID)
			if err != nil || !ok {
				return sessionEnded(s.ID)
			}
			rec, native, err = attach.Env{Log: log, Store: store}.StatusLocked(ctx, rec)
			if err != nil {
				return err
			}
			if native {
				settled = rec
			}
			if err := gate(rec, time.Now()); err != nil {
				return err
			}
			fs := sessionOf(rec, s.Panes)
			mark, ev, after := verb.plan(fs, fp, rec)
			ev.Agent, ev.Session, ev.Via = fs.Agent, fs.ID, driver.Pane
			ev.Pane = &eventlog.PaneRef{Server: fp.Server, ID: fp.ID}
			if err := store.Put(ctx, mark); err != nil {
				return err
			}
			// From here the keys may reach the agent, whatever fails next, so
			// the verb is logged however typing went, under a budget of its own
			// if typing spent the verb's.
			d = Delivery{Session: fs, Pane: &fp, Via: driver.Pane, Sent: mark.Sent}
			pressed := verb.press(ctx, fs, fp)
			logCtx := ctx
			if pressed != nil {
				var cancel context.CancelFunc
				logCtx, cancel = context.WithTimeout(context.WithoutCancel(ctx), cleanupTimeout)
				defer cancel()
			}
			if after != nil {
				err = store.Report(logCtx, log, *after, &ev)
			} else {
				err = log.Append(logCtx, &ev)
			}
			if err == nil {
				d.Seq = ev.Seq
			}
			switch {
			case pressed != nil:
				return errors.Join(pressed, err)
			case err != nil:
				return fmt.Errorf("%s delivered to %s but not logged; do not repeat it: %w", ev.Event, fp.ID, err)
			}
			return nil
		})
	})
	if native {
		projectNative(ctx, log, store, settled)
	}
	return d, err
}

// projectNative projects what a native status proved, saved under a control
// lock, onto the panes the record lists, once the lock is released and the
// verb was delivered. It is best effort, and no verb fails on it: the record
// holds the change, and the session's next hook or reconciliation projects it
// again.
func projectNative(ctx context.Context, log *eventlog.Log, store session.Store, rec session.Record) {
	_, _, _ = attach.Env{Log: log, Store: store}.Project(ctx, rec)
}

// paneGate applies the pane's checks: it shows the session's main agent,
// and that agent holds its terminal's foreground.
func paneGate(s Session, p Pane, v View) error {
	if p.View == attach.ViewSubagent {
		return &RefusedError{RefuseSubagent, fmt.Sprintf("%s shows a subagent of %s; switch back to the main agent", p.ID, s.ID)}
	}
	for _, l := range v.links {
		if l.Client.Pane.Server == p.Server && l.Client.Pane.ID == p.ID && !l.Client.Foreground() {
			return &RefusedError{RefuseBackground, fmt.Sprintf("%s in %s is not in the foreground; %s is", p.Agent, p.ID, p.Command)}
		}
	}
	return nil
}

func findPane(v View, server, id string) (Pane, bool) {
	for _, p := range v.Panes {
		if p.Server == server && p.ID == id {
			return p, true
		}
	}
	return Pane{}, false
}

// stored reports whether the pane's link to its session is the attachment
// stored on the pane, which the pane's lock guards.
func stored(v View, p Pane) bool {
	for _, l := range v.links {
		if l.Client.Pane.Server == p.Server && l.Client.Pane.ID == p.ID {
			return l.Stored
		}
	}
	return false
}

func describe(state, kind string) string {
	if kind != "" {
		return state + " (" + kind + ")"
	}
	return state
}
