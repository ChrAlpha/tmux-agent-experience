package attach

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// Claude Code's status file says the turn is over while no hook did, as an
// interrupt leaves it: reconciliation applies the same idle transition and
// logs it as its own event.
func TestReconcileEndsATurnFromClaudesStatusFile(t *testing.T) {
	tb, err := proc.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	self, ok := tb.Get(os.Getpid())
	if !ok || self.Start == "" {
		t.Fatal("this process is not in its own process table")
	}
	w := &World{Proc: proc.NewTable([]proc.Process{{PID: self.PID, Start: self.Start, Comm: "claude"}})}
	for _, c := range []struct {
		name    string
		status  string
		updated time.Time
		want    string
		events  int
	}{
		{"fresh idle", "idle", time.Now().Add(time.Second), adapter.Idle, 1},
		{"stale idle", "idle", time.Now().Add(-time.Minute), adapter.Working, 0},
		{"busy", "busy", time.Now().Add(time.Second), adapter.Working, 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			log, store := eventlog.Open(dir), session.Store{Dir: dir}
			statusFile := filepath.Join(t.TempDir(), "status.json")
			body, _ := json.Marshal(map[string]any{
				"sessionId": "c1", "status": c.status, "statusUpdatedAt": c.updated.UnixMilli(), "procStart": self.Start,
			})
			if err := os.WriteFile(statusFile, body, 0o600); err != nil {
				t.Fatal(err)
			}
			rec := session.Record{
				Agent: proc.Claude, ID: "c1", Main: adapter.Working, Turn: "t1",
				Host: session.Host{PID: self.PID, Start: self.Start, Role: proc.Terminal},
			}
			// The record's last hook contact is recent; only a later status
			// proves the turn over.
			rec.LastHookAt = time.Now()
			rec.StatusFile = statusFile
			if err := store.Put(context.Background(), rec); err != nil {
				t.Fatal(err)
			}
			if err := Reconcile(context.Background(), Env{Log: log, Store: store}, w); err != nil {
				t.Fatal(err)
			}
			got, ok, err := store.Get(context.Background(), proc.Claude, "c1")
			if err != nil || !ok {
				t.Fatal(err)
			}
			if got.State() != c.want {
				t.Fatalf("state = %s (%s), want %s", got.State(), got.Kind(), c.want)
			}
			events, err := log.Since(context.Background(), 0)
			if err != nil {
				t.Fatal(err)
			}
			if len(events) != c.events || (c.events == 1 && events[0].Event != eventlog.Idle) {
				t.Fatalf("events = %+v", events)
			}
		})
	}
}

// selfHost is this process as a session's host, and a status file of a
// session of that host, which names the host's start as tmag reads it.
func selfHost(t *testing.T) (session.Host, func(path, sessionID, status string, at time.Time)) {
	t.Helper()
	tb, err := proc.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	self, ok := tb.Get(os.Getpid())
	if !ok || self.Start == "" {
		t.Fatal("this process is not in its own process table")
	}
	write := func(path, sessionID, status string, at time.Time) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{
			"sessionId": sessionID, "status": status, "statusUpdatedAt": at.UnixMilli(), "procStart": self.Start,
		})
		if err := os.WriteFile(path, body, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return session.Host{PID: self.PID, Start: self.Start, Role: proc.Terminal}, write
}

// An answer hook's request closes once the status file proves its dialog
// closed after the hook began: busy closes that request alone while the turn
// goes on, idle ends the turn with every request of its main agent. A status
// that proves nothing, a file that cannot be read, a session a subagent's
// request also blocks, or one another process runs now, is left as it is.
func TestCloseDialogClosesWhatTheStatusProves(t *testing.T) {
	host, write := selfHost(t)
	began := time.Now()
	after, before := began.Add(time.Second), began.Add(-time.Second)
	request := func(id, agent string) session.Request {
		return session.Request{ID: id, Prompt: adapter.Prompt{Agent: agent, Tool: "Bash"}, Turn: "t1", Hook: true, Since: began.UTC()}
	}
	for _, c := range []struct {
		name     string
		status   string
		session  string
		at       time.Time
		requests []session.Request
		otherPID bool
		file     string // "malformed" or "missing" instead of the status
		closed   bool
		open     []string // the requests left open
		state    string
		event    string
	}{
		{name: "busy", status: "busy", at: after, requests: []session.Request{request("r1", ""), request("r2", "")},
			closed: true, open: []string{"r2"}, state: adapter.Blocked, event: eventlog.Working},
		{name: "busy alone", status: "busy", at: after, requests: []session.Request{request("r1", "")},
			closed: true, state: adapter.Working, event: eventlog.Working},
		{name: "idle", status: "idle", at: after, requests: []session.Request{request("r1", ""), request("r2", "")},
			closed: true, state: adapter.Idle, event: eventlog.Idle},
		{name: "waiting", status: "waiting", at: after, requests: []session.Request{request("r1", "")},
			open: []string{"r1"}, state: adapter.Blocked},
		{name: "stale", status: "busy", at: before, requests: []session.Request{request("r1", "")},
			open: []string{"r1"}, state: adapter.Blocked},
		{name: "another session", status: "busy", session: "c2", at: after, requests: []session.Request{request("r1", "")},
			open: []string{"r1"}, state: adapter.Blocked},
		{name: "a subagent asks too", status: "busy", at: after, requests: []session.Request{request("r1", ""), request("r2", "a1")},
			open: []string{"r1", "r2"}, state: adapter.Blocked},
		{name: "another process", status: "busy", at: after, requests: []session.Request{request("r1", "")}, otherPID: true,
			open: []string{"r1"}, state: adapter.Blocked},
		{name: "malformed", status: "busy", at: after, requests: []session.Request{request("r1", "")}, file: "malformed",
			open: []string{"r1"}, state: adapter.Blocked},
		{name: "missing", status: "busy", at: after, requests: []session.Request{request("r1", "")}, file: "missing",
			open: []string{"r1"}, state: adapter.Blocked},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			env := Env{Log: eventlog.Open(dir), Store: session.Store{Dir: dir}}
			statusFile := filepath.Join(t.TempDir(), "status.json")
			rec := session.Record{
				Agent: proc.Claude, ID: "c1", Main: adapter.Working, Turn: "t1", Host: host,
				StatusFile: statusFile, Requests: c.requests, LastHookAt: began,
			}
			watched := rec
			if c.otherPID {
				rec.Host.PID++ // the session moved to another process since
			}
			if err := env.Store.Put(context.Background(), rec); err != nil {
				t.Fatal(err)
			}
			sessionID := "c1"
			if c.session != "" {
				sessionID = c.session
			}
			switch c.file {
			case "":
				write(statusFile, sessionID, c.status, c.at)
			case "malformed":
				write(statusFile, sessionID, c.status, c.at)
				body, _ := os.ReadFile(statusFile)
				if err := os.WriteFile(statusFile, body[:len(body)-1], 0o600); err != nil {
					t.Fatal(err)
				}
			}
			got, closed, err := env.CloseDialog(context.Background(), watched, "r1", began)
			if err != nil || closed != c.closed {
				t.Fatalf("closed = %v, %v; want %v", closed, err, c.closed)
			}
			stored, _, _ := env.Store.Get(context.Background(), proc.Claude, "c1")
			if !got.Same(stored) {
				t.Fatalf("returned %+v, stored %+v", got, stored)
			}
			var open []string
			for _, q := range stored.Requests {
				open = append(open, q.ID)
			}
			if !slices.Equal(open, c.open) || stored.State() != c.state {
				t.Fatalf("open %v, state %s; want %v, %s", open, stored.State(), c.open, c.state)
			}
			events, err := env.Log.Since(context.Background(), 0)
			if err != nil {
				t.Fatal(err)
			}
			switch {
			case c.event == "" && len(events) != 0:
				t.Fatalf("events = %+v", events)
			case c.event != "" && (len(events) != 1 || events[0].Event != c.event || events[0].State != c.state):
				t.Fatalf("events = %+v; want one %s", events, c.event)
			}
		})
	}
	t.Run("ended", func(t *testing.T) {
		dir := t.TempDir()
		env := Env{Log: eventlog.Open(dir), Store: session.Store{Dir: dir}}
		got, closed, err := env.CloseDialog(context.Background(), session.Record{Agent: proc.Claude, ID: "gone", Host: host}, "r1", began)
		if err != nil || closed || got.ID != "" {
			t.Fatalf("a session that ended = %+v, %v, %v", got, closed, err)
		}
	})
}

// Claude Code ends an answer hook as it writes the status that closes the
// hook's dialog, in either order: a close the hook decided lands in its
// record and then in the log even when the signal comes between the two.
func TestACloseInItsRecordIsLoggedWhateverEndsItsCaller(t *testing.T) {
	host, write := selfHost(t)
	began := time.Now()
	dir := t.TempDir()
	env := Env{Log: eventlog.Open(dir), Store: session.Store{Dir: dir}}
	statusFile := filepath.Join(t.TempDir(), "status.json")
	rec := session.Record{
		Agent: proc.Claude, ID: "c1", Main: adapter.Working, Turn: "t1", Host: host, StatusFile: statusFile, LastHookAt: began,
		Requests: []session.Request{{ID: "r1", Prompt: adapter.Prompt{Tool: "Bash"}, Turn: "t1", Hook: true, Since: began.UTC()}},
	}
	if err := env.Store.Put(context.Background(), rec); err != nil {
		t.Fatal(err)
	}
	write(statusFile, "c1", "idle", began.Add(time.Second))
	// Another writer holds the log, so the close waits for it once its
	// record is stored.
	held, release, logged := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		logged <- env.Log.WithLock(context.Background(), func() error { close(held); <-release; return nil })
	}()
	<-held
	signal, cancel := context.WithCancel(context.Background())
	defer cancel()
	type result struct {
		closed bool
		err    error
	}
	done := make(chan result, 1)
	go func() {
		_, closed, err := env.CloseDialog(signal, rec, "r1", began)
		done <- result{closed, err}
	}()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		stored, _, err := env.Store.Get(context.Background(), proc.Claude, "c1")
		if err != nil {
			t.Fatal(err)
		}
		if len(stored.Requests) == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the close never reached its record")
		}
	}
	cancel()
	close(release)
	if err := <-logged; err != nil {
		t.Fatal(err)
	}
	if r := <-done; !r.closed {
		t.Fatalf("closed = %v, %v", r.closed, r.err)
	}
	events, err := env.Log.Since(context.Background(), 0)
	if err != nil || len(events) != 1 || events[0].Event != eventlog.Idle || events[0].State != adapter.Idle || len(events[0].Requests) != 0 {
		t.Fatalf("events = %+v, %v; want the Idle its record shows", events, err)
	}
}

// A blocked session whose answer hook is gone, as Claude Code ends it on No
// or Esc, or that no hook waited beside, has its requests closed once its
// status file proves after the last hook contact that no dialog is up: busy
// closes them while the turn goes on, idle ends the turn. A session a
// subagent's request blocks keeps today's rules, and a status that proves
// nothing changes nothing.
func TestReconcileClosesDialogsFromClaudesStatusFile(t *testing.T) {
	host, write := selfHost(t)
	w := &World{Proc: proc.NewTable([]proc.Process{{PID: host.PID, Start: host.Start, Comm: "claude"}})}
	last := time.Now()
	request := func(id, agent string) session.Request {
		return session.Request{ID: id, Prompt: adapter.Prompt{Agent: agent, Tool: "Bash"}, Turn: "t1", Since: last.UTC()}
	}
	for _, c := range []struct {
		name     string
		status   string
		at       time.Time
		requests []session.Request
		state    string
		open     int
		event    string
	}{
		{"busy", "busy", last.Add(time.Second), []session.Request{request("r1", ""), request("r2", "")}, adapter.Working, 0, eventlog.Working},
		{"idle", "idle", last.Add(time.Second), []session.Request{request("r1", "")}, adapter.Idle, 0, eventlog.Idle},
		{"waiting", "waiting", last.Add(time.Second), []session.Request{request("r1", "")}, adapter.Blocked, 1, ""},
		{"stale", "idle", last.Add(-time.Second), []session.Request{request("r1", "")}, adapter.Blocked, 1, ""},
		{"a subagent asks", "idle", last.Add(time.Second), []session.Request{request("r1", ""), request("r2", "a1")}, adapter.Blocked, 2, ""},
		{"only a subagent asks", "busy", last.Add(time.Second), []session.Request{request("r2", "a1")}, adapter.Blocked, 1, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			env := Env{Log: eventlog.Open(dir), Store: session.Store{Dir: dir}}
			statusFile := filepath.Join(t.TempDir(), "status.json")
			write(statusFile, "c1", c.status, c.at)
			rec := session.Record{
				Agent: proc.Claude, ID: "c1", Main: adapter.Working, Turn: "t1", Host: host,
				StatusFile: statusFile, Requests: c.requests, LastHookAt: last,
			}
			if err := env.Store.Put(context.Background(), rec); err != nil {
				t.Fatal(err)
			}
			if err := Reconcile(context.Background(), env, w); err != nil {
				t.Fatal(err)
			}
			got, ok, err := env.Store.Get(context.Background(), proc.Claude, "c1")
			if err != nil || !ok {
				t.Fatal(err)
			}
			if got.State() != c.state || len(got.Requests) != c.open {
				t.Fatalf("state %s with %d requests, want %s with %d", got.State(), len(got.Requests), c.state, c.open)
			}
			events, err := env.Log.Since(context.Background(), 0)
			if err != nil {
				t.Fatal(err)
			}
			switch {
			case c.event == "" && len(events) != 0:
				t.Fatalf("events = %+v", events)
			case c.event != "" && (len(events) != 1 || events[0].Event != c.event || events[0].State != c.state || len(events[0].Requests) != 0):
				t.Fatalf("events = %+v; want one %s", events, c.event)
			}
		})
	}
}
