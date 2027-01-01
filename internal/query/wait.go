package query

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/fswatch"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// ErrNoTurn reports that a submitted prompt started no turn within the grace
// period, e.g. because it was a slash command.
var ErrNoTurn = errors.New("no turn started")

// waitPoll is how often a wait reads the records it waits on where the
// kernel tells it no changes, and livenessInterval how often it checks that
// a session's process still runs, which it also does when the kernel tells
// it the process exited.
const (
	waitPoll         = 200 * time.Millisecond
	livenessInterval = 2 * time.Second
)

// WaitOptions tune Wait.
type WaitOptions struct {
	States []string
	// Prompted, when set, waits for the turn of a prompt tmag delivered to
	// the session while it was in this turn ("" for none): only a turn that
	// prompt started counts, and Wait fails with ErrNoTurn if none starts
	// within Grace.
	Prompted *string
	// Sent selects the exact confirmation for a Pi or oh-my-pi prompt.
	Sent time.Time
	// Turn, when the prompt's channel named the turn it started, is that
	// turn: only it counts, whatever other turn starts meanwhile.
	Turn string
	// Turned counts only a record that names a turn: a session whose first
	// prompt was on its command line, until that prompt's turn shows. Wait
	// fails with ErrNoTurn if none shows within Grace.
	Turned bool
	// Grace is how long a prompt may take to start a turn; PendingWindow
	// when 0.
	Grace time.Duration
}

// WaitResult identifies the state reached and the turn the caller asked
// about. Named means that reading the latest reply could give another turn.
type WaitResult struct {
	State, Kind, Turn string
	Named             bool
}

// Wait blocks until session s reaches one of o.States, as its record says.
// A delivery wait names the turn that confirmed it. Wait fails with
// ErrEnded when the session ends, wherever it runs. A pane that stops
// showing the session does not end the wait.
//
// It reads the record, where every change lands first, rather than the
// event log, so it misses no state the session stays in. A turn a prompt
// started shows there once its hooks report it: they clear the prompt's
// Sent mark, or report another turn.
func Wait(ctx context.Context, store session.Store, s Session, o WaitOptions) (WaitResult, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	w := watchRecords(store, []Session{s})
	defer w.close()
	started := o.Prompted == nil && !o.Turned
	if o.Grace == 0 {
		o.Grace = PendingWindow
	}
	grace := time.Now().Add(o.Grace)
	nextLive := time.Now().Add(livenessInterval)
	for {
		rec, ok, err := store.Get(ctx, s.Agent, s.ID)
		if err != nil && ctx.Err() != nil {
			return WaitResult{}, ctx.Err()
		}
		if err == nil && !ok {
			return WaitResult{}, fmt.Errorf("%w: %s", ErrEnded, s.ID)
		}
		// A record that cannot be read is read again once it changes.
		until := time.Now().Add(livenessInterval)
		if err == nil {
			result := WaitResult{State: rec.State(), Kind: rec.Kind(), Turn: rec.Turn}
			switch {
			case !o.Sent.IsZero() && (s.Agent == proc.Pi || s.Agent == proc.OMP):
				i := slices.IndexFunc(rec.Confirmed, func(c session.Confirmation) bool { return c.Sent.Equal(o.Sent) })
				if i < 0 {
					if !rec.Sent.Equal(o.Sent) {
						return WaitResult{}, errors.New("the prompted turn cannot be identified")
					}
					break
				}
				started = true
				c := rec.Confirmed[i]
				result.Turn = c.Turn
				if c.Settled {
					result.State, result.Kind = adapter.Idle, c.Kind
				}
				result.Named = rec.Turn != c.Turn || result.State == adapter.Blocked
			case started:
			case o.Turned:
				started = rec.Turn != ""
			case o.Turn != "":
				started = rec.Turn == o.Turn
			default:
				started = rec.Sent.IsZero() || rec.Turn != *o.Prompted
			}
			if started && slices.Contains(o.States, result.State) {
				return result, nil
			}
			if !started && !time.Now().Before(grace) {
				return result, ErrNoTurn
			}
			if w.host(ctx, rec.Host.PID) {
				nextLive = time.Now()
			}
			if now := time.Now(); !now.Before(nextLive) {
				nextLive = now.Add(livenessInterval)
				if rec.Host.PID > 0 && !proc.Running(ctx, rec.Host.PID, rec.Host.Start) {
					return WaitResult{}, fmt.Errorf("%w: the process of %s exited", ErrEnded, s.ID)
				}
			}
			until = nextLive
			if !started && grace.Before(until) {
				until = grace
			}
		}
		exited, err := w.wait(ctx, until)
		if err != nil {
			return WaitResult{}, err
		}
		if exited {
			nextLive = time.Now()
		}
	}
}

// recordWatch wakes a wait on session records: when one of them changes,
// when a process it watches exits, and at the time the wait names.
type recordWatch struct {
	records *fswatch.Watcher
	exited  chan struct{}
	hosts   map[int]bool
}

func watchRecords(store session.Store, sessions []Session) *recordWatch {
	var paths []string
	for _, s := range sessions {
		if path, err := store.Path(s.Agent, s.ID); err == nil { // a session the store cannot name has no record
			paths = append(paths, path)
		}
	}
	return &recordWatch{records: fswatch.Watch(waitPoll, paths...), exited: make(chan struct{}, 1), hosts: map[int]bool{}}
}

// host watches for the exit of process pid, within ctx, and reports whether
// it was not watched yet: its session's wait then checks at once that it
// runs, so that the process watched is the one the record names, not one
// that took its pid since.
func (w *recordWatch) host(ctx context.Context, pid int) bool {
	if pid <= 0 || w.hosts[pid] {
		return false
	}
	w.hosts[pid] = true
	fswatch.Exit(ctx, pid, w.exited)
	return true
}

// wait returns when a record may have changed, when a watched process
// exited, which it reports, or at until.
func (w *recordWatch) wait(ctx context.Context, until time.Time) (exited bool, err error) {
	t := time.NewTimer(time.Until(until))
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false, ctx.Err()
	case <-w.exited:
		return true, nil
	case <-w.records.C:
	case <-t.C:
	}
	return false, nil
}

func (w *recordWatch) close() { w.records.Close() }

// shownPoll is how often WaitShown looks at the pane: it reads the world,
// which costs more than a record.
const shownPoll = 500 * time.Millisecond

// WaitShown blocks until the pane shows a session tmag can prove, and
// returns that session. An agent started in a pane a moment ago, by a person
// or by another agent with tmux, shows its session from its first hook. It
// fails with ErrNotFound once the pane is gone, and with a DeadError as soon
// as it sees tmux keep the pane dead. A look at a world that did not list
// the pane's server sees neither, and the wait goes on.
func WaitShown(ctx context.Context, store session.Store, ref eventlog.PaneRef) (Session, error) {
	tick := time.NewTicker(shownPoll)
	defer tick.Stop()
	for {
		v, w, err := Load(ctx, store)
		if err == nil && w.Listed(ref.Server) {
			p, ok := w.Find(ref.Server, ref.ID)
			switch {
			case !ok:
				return Session{}, fmt.Errorf("%w: pane %s is gone", ErrNotFound, ref.ID)
			case p.Dead:
				return Session{}, fmt.Errorf("pane %s is dead: %w", ref.ID, &DeadError{Status: p.DeadStatus})
			}
			if t, err := paneTarget(v, ref, ref.ID); err == nil && t.Session != nil {
				return *t.Session, nil
			}
		}
		select {
		case <-ctx.Done():
			return Session{}, ctx.Err()
		case <-tick.C:
		}
	}
}

// DeadError reports a pane whose program has ended, which tmux keeps, dead,
// while its remain-on-exit option is on: it shows no session, and keeps on
// its screen what the program printed. Status is the program's exit status
// as tmux gives it, "" when it gives none.
type DeadError struct{ Status string }

func (e *DeadError) Error() string {
	if e.Status == "" {
		return "its program has ended"
	}
	return "its program exited with status " + e.Status
}

// Reached is where one session of a wait over several stands: the state it
// reached, whether it settled the asks that were waited on, or whether it
// ended.
type Reached struct {
	Session Session `json:"session"`
	State   string  `json:"state,omitempty"`
	Kind    string  `json:"kind,omitempty"`
	// Settled says it owes the caller nothing more of what was waited on:
	// it replied, or the turn a final ask started ended.
	Settled bool `json:"settled,omitempty"`
	Ended   bool `json:"ended,omitempty"`
}

// Awaited is one session a wait over several waits on: for one of states,
// or, when Owed names obligations, until it owes none of them or needs the
// person.
type Awaited struct {
	Session Session
	States  []string
	Owed    []string
}

// Owing are the sessions that owe the caller an answer, each with every
// obligation it owes the caller: what wait --asked waits on.
func Owing(v View, c Caller) ([]Awaited, error) {
	if c.By == nil || c.By.Session == "" {
		return nil, ErrNoSender
	}
	me, now := asker(c), time.Now()
	var out []Awaited
	for _, r := range v.records {
		var ids []string
		for _, o := range r.Owing(now) {
			if o.To == me {
				ids = append(ids, o.ID)
			}
		}
		if s, ok := v.Session(r.Agent, r.ID); ok && ids != nil {
			out = append(out, Awaited{Session: s, Owed: ids})
		}
	}
	return out, nil
}

// WaitMany blocks until any of the awaited sessions, or all of them, reach
// what each waits for, and returns where each one that did stands. An ended
// session counts as reached. It reads records, as Wait does.
func WaitMany(ctx context.Context, store session.Store, awaited []Awaited, all bool) ([]Reached, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	sessions := make([]Session, len(awaited))
	for i, a := range awaited {
		sessions[i] = a.Session
	}
	w := watchRecords(store, sessions)
	defer w.close()
	nextLive := time.Now()
	for {
		live := !time.Now().Before(nextLive)
		if live {
			nextLive = time.Now().Add(livenessInterval)
		}
		var reached []Reached
		for _, a := range awaited {
			if r, ok := standing(ctx, store, a, live, w); ok {
				reached = append(reached, r)
			}
		}
		if err := ctx.Err(); err != nil {
			return reached, err
		}
		if len(reached) > 0 && (!all || len(reached) == len(awaited)) {
			return reached, nil
		}
		exited, err := w.wait(ctx, nextLive)
		if err != nil {
			return reached, err
		}
		if exited {
			nextLive = time.Now()
		}
	}
}

// standing reads where one awaited session stands, and whether that is what it
// is waited for. live checks that its process still runs, as does a process
// w starts to watch.
func standing(ctx context.Context, store session.Store, a Awaited, live bool, w *recordWatch) (Reached, bool) {
	s := a.Session
	rec, ok, err := store.Get(ctx, s.Agent, s.ID)
	if err != nil {
		return Reached{}, false
	}
	if ok && w.host(ctx, rec.Host.PID) {
		live = true
	}
	if !ok || live && rec.Host.PID > 0 && !proc.Running(ctx, rec.Host.PID, rec.Host.Start) {
		return Reached{Session: s, Ended: true}, true
	}
	r := Reached{Session: s, State: rec.State(), Kind: rec.Kind()}
	if a.Owed == nil {
		return r, slices.Contains(a.States, r.State)
	}
	r.Settled = !slices.ContainsFunc(rec.Owing(time.Now()), func(o eventlog.Obligation) bool { return slices.Contains(a.Owed, o.ID) })
	return r, r.Settled || r.State == adapter.Blocked
}
