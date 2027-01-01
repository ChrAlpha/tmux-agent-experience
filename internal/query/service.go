package query

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/attach"
	"github.com/ChrAlpha/tmux-agent-experience/internal/codexsvc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/driver"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// serviceTimeout bounds each exchange with an agent service. An interrupt of
// a steered Codex turn was seen never to be answered.
const serviceTimeout = 5 * time.Second

// reach connects to the agent service a session runs in and proves it is
// that service: the socket's peer is the session's host, or an ancestor of
// it, since hooks may run in a helper the daemon started.
func reach(ctx context.Context, s Session, rec session.Record) (*codexsvc.Client, error) {
	host := rec.Host
	if host.PID == 0 || !proc.Running(ctx, host.PID, host.Start) {
		return nil, &RefusedError{RefuseChanged, fmt.Sprintf("the service %s ran in has exited", s.ID)}
	}
	sock := codexsvc.Socket()
	c, err := codexsvc.Dial(ctx, sock)
	if err != nil {
		return nil, fmt.Errorf("cannot reach the Codex daemon at %s: %w", sock, err)
	}
	t, err := proc.Snapshot(ctx)
	if err != nil {
		c.Close()
		return nil, err
	}
	if p, ok := t.Get(host.PID); ok && !p.Uncertain && (host.Start == "" || p.Start == host.Start) {
		if slices.Contains(t.Ancestors(host.PID), c.PeerPID) {
			return c, nil
		}
	}
	c.Close()
	return nil, &RefusedError{RefuseUnbound, fmt.Sprintf("%s is served by process %d, which does not run %s", sock, c.PeerPID, s.ID)}
}

// serviceVerb is one verb carried by an agent service.
type serviceVerb struct {
	gate stateGate
	// check asks the service whether it agrees, before anything is logged.
	check func(ctx context.Context, c *codexsvc.Client) error
	// mark records the verb on the session, under its lock, and returns the
	// event to log.
	mark func(rec *session.Record) eventlog.Event
	// deliver carries the verb, after the lock is released.
	deliver func(ctx context.Context, c *codexsvc.Client) error
}

// throughService delivers a verb through the agent service s runs in.
// tmag's gate comes first; then the service is reached, proven and asked
// whether it agrees. The verb is marked on the session and logged under the
// session's lock, against fresh state, and delivered after the lock is
// released: the service may run the session's hooks, which wait for that
// lock, before it answers.
func throughService(outer context.Context, log *eventlog.Log, v View, s Session, verb serviceVerb) (Delivery, error) {
	if err := gateOf(v, s, verb.gate); err != nil {
		return Delivery{}, err
	}
	store := session.Store{Dir: log.Dir}
	rec, ok, err := store.Get(outer, s.Agent, s.ID)
	if err != nil || !ok {
		return Delivery{}, sessionEnded(s.ID)
	}
	ctx, cancel := context.WithTimeout(outer, serviceTimeout)
	defer cancel()
	c, err := reach(ctx, s, rec)
	if err != nil {
		return Delivery{}, err
	}
	defer c.Close()
	if err := verb.check(ctx, c); err != nil {
		return Delivery{}, err
	}

	d, undo, project, err := recordDelivery(ctx, log, s, verb.gate, driver.Service, nil, func() error {
		return sessionEnded(s.ID)
	}, verb.mark, nil)
	defer project(outer)
	if err != nil {
		return Delivery{}, err
	}
	if err := outer.Err(); err != nil {
		return undone(outer, d, &NotTakenError{Seq: d.Seq, Target: s.ID, Err: err}, undo) // nothing written
	}
	ctx, cancelDelivery := context.WithTimeout(outer, serviceTimeout)
	defer cancelDelivery()
	if err := verb.deliver(ctx, c); err != nil {
		return undone(outer, d, deliveryFailure(d, err), undo)
	}
	return d, nil
}

// undone reports a delivery that failed after it was marked and logged. A
// failure that proves nothing was delivered takes the delivery's marks back,
// so the next delivery the failure's next: line advises is not held off by
// this one; a refusal returns no delivery.
func undone(outer context.Context, d Delivery, failure error, undo func(context.Context) error) (Delivery, error) {
	var refused *RefusedError
	var notTaken *NotTakenError
	if errors.As(failure, &refused) || errors.As(failure, &notTaken) {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(outer), time.Second)
		defer cancel()
		failure = errors.Join(failure, undo(ctx))
	}
	if refused != nil {
		return Delivery{}, failure
	}
	return d, failure
}

// deliveryFailure reports a failed write after its event was logged. A
// JSON-RPC error response from the Codex daemon refuses the request, which
// proves nothing was taken; anything else leaves the outcome unknown.
func deliveryFailure(d Delivery, err error) error {
	if errors.Is(err, codexsvc.ErrTurnChanged) {
		return &RefusedError{RefuseChanged, fmt.Sprintf("%s's active turn changed before it took the prompt: %v", d.Session.ID, err)}
	}
	var rpc *codexsvc.RPCError
	if errors.As(err, &rpc) {
		return &NotTakenError{Seq: d.Seq, Target: d.Session.ID, Err: err}
	}
	return unknownDelivery(d, err)
}

// unknownDelivery reports a write whose outcome tmag cannot know.
func unknownDelivery(d Delivery, err error) error {
	return fmt.Errorf("logged at seq %d; whether %s took it is unknown: %w", d.Seq, d.Session.ID, err)
}

// recordDelivery marks a delivery on the session under its lock, against
// its fresh record, and logs the event before releasing it: the session's
// hooks wait for the same lock, so what the delivery causes is logged after
// it. The channel is reached and checked already, so only the session's own
// gate runs again; proven, when not nil, is the inbox that channel was
// proven on. gone says what a session that ended meanwhile is. decide, when
// not nil, fixes what the delivery depends on before it is marked and
// logged: it runs under the session's lock, after the fresh gate.
//
// undo takes back what mark set, for a delivery that proved it took nothing.
func recordDelivery(ctx context.Context, log *eventlog.Log, s Session, gate stateGate, via string, proven *session.Inbox, gone func() error, mark func(*session.Record) eventlog.Event, decide func(session.Record)) (Delivery, func(context.Context) error, func(context.Context), error) {
	store := session.Store{Dir: log.Dir}
	var d Delivery
	var prior, marked, settled session.Record
	native := false
	err := store.Lock(ctx, s.Agent, s.ID, func() error {
		rec, ok, err := store.Get(ctx, s.Agent, s.ID)
		if err != nil || !ok {
			return gone()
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
		if err := inboxChanged(s, rec, proven); err != nil {
			return err
		}
		if decide != nil {
			decide(rec)
		}
		fs := sessionOf(rec, s.Panes)
		prior = rec
		ev := mark(&rec)
		marked = rec
		if rec.Reports() != prior.Reports() {
			rec.Report(&ev) // the mark opened an obligation
		}
		ev.Agent, ev.Session, ev.Via = fs.Agent, fs.ID, via
		if err := store.Put(ctx, rec); err != nil {
			return err
		}
		if err := log.Append(ctx, &ev); err != nil {
			// Nothing was delivered: the record goes back to what it was,
			// marks included, for the next delivery to go through.
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), cleanupTimeout)
			defer cancel()
			return errors.Join(err, store.Put(cleanup, prior))
		}
		d = Delivery{Session: fs, Via: via, Seq: ev.Seq, Sent: rec.Sent}
		return nil
	})
	// What a native status proved, applied here, reaches the panes once the
	// channel was written: projecting it first could spend the delivery's
	// budget.
	project := func(outer context.Context) {
		if native {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(outer), cleanupTimeout)
			defer cancel()
			projectNative(ctx, log, store, settled)
		}
	}
	return d, unmark(log, store, s, prior, marked), project, err
}

// unmark returns what takes back the marks a delivery set on its session
// (Sent, Queued, Halted, the end a notice told of) and the obligation it
// opened: each mark the record
// still holds goes back to what it was, under the session's lock. A mark is
// the time it was set, to the nanosecond, so one a later delivery set is
// never taken for this one's. The marks are tmag's own, not part of what an
// event reports, so taking one back logs nothing; closing the obligation
// logs the Owes event that reports it.
func unmark(log *eventlog.Log, store session.Store, s Session, prior, marked session.Record) func(context.Context) error {
	return func(ctx context.Context) error {
		return store.Lock(ctx, s.Agent, s.ID, func() error {
			cur, ok, err := store.Get(ctx, s.Agent, s.ID)
			if err != nil || !ok {
				return err
			}
			changed := false
			back := func(field *time.Time, was, set time.Time) {
				if !set.Equal(was) && field.Equal(set) {
					*field, changed = was, true
				}
			}
			back(&cur.Sent, prior.Sent, marked.Sent)
			back(&cur.Queued, prior.Queued, marked.Queued)
			back(&cur.Halted, prior.Halted, marked.Halted)
			owed := false
			for _, o := range marked.Owes {
				if !slices.ContainsFunc(prior.Owes, func(p eventlog.Obligation) bool { return p.ID == o.ID }) {
					owed = cur.Settle(o.ID) || owed
				}
			}
			for _, t := range marked.Notified {
				if i := slices.Index(cur.Notified, t); i >= 0 && !slices.Contains(prior.Notified, t) {
					cur.Notified, changed = slices.Delete(slices.Clone(cur.Notified), i, i+1), true
				}
			}
			switch {
			case owed:
				return store.Report(ctx, log, cur, &eventlog.Event{Event: eventlog.Owes})
			case changed:
				return store.Put(ctx, cur)
			}
			return nil
		})
	}
}

// inboxChanged reports a fresh record that no longer names the inbox the
// channel was proven on, or whose session runs otherwise than when the
// driver chose that channel for it.
func inboxChanged(s Session, rec session.Record, proven *session.Inbox) error {
	switch {
	case proven == nil:
		return nil
	case !session.SameInbox(rec.Inbox, proven):
		return &RefusedError{RefuseChanged, fmt.Sprintf("%s's inbox changed while it was reached", s.ID)}
	case string(rec.Host.Role) != s.Runtime:
		return &RefusedError{RefuseChanged, fmt.Sprintf("%s runs as a %s now, not as the %s it was reached as", s.ID, rec.Host.Role, s.Runtime)}
	}
	return nil
}

// threadStatus reads the daemon's status for s, refusing a thread it no
// longer has loaded.
func threadStatus(ctx context.Context, c *codexsvc.Client, s Session) (string, error) {
	st, err := c.ThreadStatus(ctx, s.ID)
	if err != nil {
		return "", err
	}
	if st == codexsvc.StatusNotLoaded {
		return st, &RefusedError{RefuseChanged, fmt.Sprintf("the Codex daemon no longer has %s loaded", s.ID)}
	}
	return st, nil
}

// threadIn checks that the daemon has the thread loaded in one of the
// given statuses.
func threadIn(ctx context.Context, c *codexsvc.Client, s Session, reason string, want ...string) error {
	st, err := threadStatus(ctx, c, s)
	if err != nil {
		return err
	}
	if slices.Contains(want, st) {
		return nil
	}
	return &RefusedError{reason, fmt.Sprintf("the Codex daemon has %s %s", s.ID, st)}
}
