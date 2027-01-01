package query

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// put stores the session's record as its hooks would leave it.
func put(t *testing.T, store session.Store, rec session.Record) {
	t.Helper()
	rec.Agent, rec.ID = "claude", "s1"
	if err := store.Put(context.Background(), rec); err != nil {
		t.Fatal(err)
	}
}

var s1 = Session{ID: "s1", Agent: "claude"}

// An idle turn and the one after it can both run before the waiter
// gets CPU time, or before an inbox sends its acknowledgement.
func TestWaitUsesTheConfirmationOfItsOwnSend(t *testing.T) {
	for _, agent := range []string{"pi", "omp"} {
		store := session.Store{Dir: t.TempDir()}
		rec := session.Record{Agent: agent, ID: "receiver", Main: adapter.Idle}
		stamp := time.Now().UTC()
		for i, id := range []string{"a", "b"} {
			rec.Sent = stamp.Add(time.Duration(i))
			rec, _ = session.Apply(rec, adapter.Map(agent, adapter.Payload{HookEventName: "message_end", TurnID: id}), time.Now())
			if i == 0 {
				rec, _ = session.Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle}, time.Now())
			}
		}
		prev := ""
		for _, state := range []string{adapter.Working, adapter.Idle} {
			rec.Main = state
			if err := store.Put(t.Context(), rec); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			got, err := Wait(ctx, store, Session{Agent: agent, ID: rec.ID}, WaitOptions{Prompted: &prev, Sent: stamp, States: []string{adapter.Idle}})
			cancel()
			if err != nil || got.Turn != "a" || !got.Named || got.State != adapter.Idle {
				t.Errorf("%s second turn %s: wait got %s, %v", agent, state, got.Turn, err)
			}
		}
	}
}

// A prompt's turn counts once its hooks report it, not before: the state the
// session was in when the prompt was sent is no answer.
func TestWaitForTurnIgnoresStatesBeforeItStarts(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	put(t, store, session.Record{Main: "idle", Turn: "t0", Sent: time.Now()})
	turn := "t0"
	got := make(chan WaitResult, 1)
	go func() {
		rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle", "blocked"}, Prompted: &turn, Grace: 5 * time.Second})
		if err != nil {
			t.Error(err)
		}
		got <- rec
	}()
	time.Sleep(3 * waitPoll)
	select {
	case rec := <-got:
		t.Fatalf("the state before the turn ended the wait: %+v", rec)
	default:
	}
	put(t, store, session.Record{Main: "working", Turn: "t1"})
	time.Sleep(3 * waitPoll)
	put(t, store, session.Record{Main: "idle", Turn: "t1"})
	if rec := <-got; rec.State != "idle" || rec.Turn != "t1" {
		t.Fatalf("Wait = %+v", rec)
	}
}

// A turn that started and ended between two looks is seen by its traces:
// the prompt's mark is cleared and the turn is another.
func TestWaitSeesATurnThatEndedBetweenLooks(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	put(t, store, session.Record{Main: "idle", Turn: "t1"})
	turn := "t0"
	rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}, Prompted: &turn, Grace: time.Second})
	if err != nil || rec.Turn != "t1" {
		t.Fatalf("Wait = %+v, %v", rec, err)
	}
}

func TestWaitForTurnReportsNoTurn(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	put(t, store, session.Record{Main: "idle", Turn: "t0", Sent: time.Now()})
	turn := "t0"
	rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}, Prompted: &turn, Grace: 300 * time.Millisecond})
	if !errors.Is(err, ErrNoTurn) || rec.State != "idle" {
		t.Fatalf("Wait = %+v, %v; want ErrNoTurn", rec, err)
	}
}

// A session whose first prompt was on its command line is waited for until
// a turn shows and ends: its idle before any turn does not count, a turn
// that ended before the wait looked does, and none within the grace is
// ErrNoTurn.
func TestWaitTurnedCountsOnlyARecordThatNamesATurn(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	put(t, store, session.Record{Main: "idle"})
	got := make(chan WaitResult, 1)
	go func() {
		rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}, Turned: true, Grace: 5 * time.Second})
		if err != nil {
			t.Error(err)
		}
		got <- rec
	}()
	time.Sleep(3 * waitPoll)
	select {
	case rec := <-got:
		t.Fatalf("an idle before any turn ended the wait: %+v", rec)
	default:
	}
	put(t, store, session.Record{Main: "working", Turn: "t1"})
	time.Sleep(3 * waitPoll)
	put(t, store, session.Record{Main: "idle", Turn: "t1"})
	if rec := <-got; rec.State != "idle" || rec.Turn != "t1" {
		t.Fatalf("Wait = %+v", rec)
	}

	if rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}, Turned: true, Grace: time.Second}); err != nil || rec.Turn != "t1" {
		t.Fatalf("a turn that ended before the wait: %+v, %v", rec, err)
	}

	put(t, store, session.Record{Main: "idle"})
	if _, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}, Turned: true, Grace: 300 * time.Millisecond}); !errors.Is(err, ErrNoTurn) {
		t.Fatalf("no turn: %v; want ErrNoTurn", err)
	}
}

func TestWaitEndsWithTheSession(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	put(t, store, session.Record{Main: "working", Turn: "t1"})
	done := make(chan error, 1)
	go func() {
		_, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}})
		done <- err
	}()
	time.Sleep(2 * waitPoll)
	if err := store.Delete(ctx, "claude", "s1"); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, ErrEnded) {
		t.Fatalf("Wait err = %v, want ErrEnded", err)
	}
}

// A plain wait returns at once when the session is already in a state it
// waits for.
func TestWaitReturnsTheCurrentState(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	put(t, store, session.Record{Main: "idle", Turn: "t1"})
	if rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle", "blocked"}}); err != nil || rec.State != "idle" {
		t.Fatalf("Wait = %+v, %v", rec, err)
	}
}

// A late idle notification for the turn before a --wait prompt neither
// starts the prompt's turn nor releases its back-pressure: only a turn other
// than the one recorded before delivery does.
func TestWaitForInboxPromptIgnoresThePreviousTurnsIdleNotification(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	old := "old-turn"
	now := time.Now()
	rec := session.Record{Agent: "claude", ID: "s1", Main: adapter.Idle, Turn: old, Sent: now}
	late, _ := session.Apply(rec, adapter.Map("claude", adapter.Payload{
		HookEventName: "Notification", NotificationType: "idle_prompt", PromptID: old,
	}), now)
	if late.Sent.IsZero() {
		t.Fatal("the previous turn's idle notification cleared the prompt's Sent mark")
	}
	put(t, store, late)
	if err := liveGate(late, now); !isRefused(err, RefuseBusy) {
		t.Fatalf("the previous turn's idle notification released the send gate: %v", err)
	}
	got := make(chan WaitResult, 1)
	go func() {
		rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{adapter.Idle, adapter.Blocked}, Prompted: &old, Grace: 5 * time.Second})
		if err != nil {
			t.Error(err)
		}
		got <- rec
	}()
	time.Sleep(3 * waitPoll)
	select {
	case rec := <-got:
		t.Fatalf("the previous turn's idle notification ended the wait: %+v", rec)
	default:
	}
	// A real new turn starts: it clears Sent, and its end confirms the wait.
	working, _ := session.Apply(late, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "new-turn"}, time.Now())
	put(t, store, working)
	time.Sleep(3 * waitPoll)
	idleTurn, _ := session.Apply(working, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "new-turn"}, time.Now())
	put(t, store, idleTurn)
	if rec := <-got; rec.State != adapter.Idle || rec.Turn != "new-turn" {
		t.Fatalf("Wait = %+v", rec)
	}
}

// A prompt whose channel named the turn it started waits for that turn: one
// another prompt started meanwhile is no answer.
func TestWaitForTheNamedTurn(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	put(t, store, session.Record{Main: "idle", Turn: "t0", Sent: time.Now()})
	before := "t0"
	got := make(chan WaitResult, 1)
	go func() {
		rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle", "blocked"}, Prompted: &before, Turn: "t2", Grace: 5 * time.Second})
		if err != nil {
			t.Error(err)
		}
		got <- rec
	}()
	put(t, store, session.Record{Main: "working", Turn: "t1"})
	time.Sleep(3 * waitPoll)
	put(t, store, session.Record{Main: "idle", Turn: "t1"})
	time.Sleep(3 * waitPoll)
	select {
	case rec := <-got:
		t.Fatalf("another prompt's turn ended the wait: %+v", rec)
	default:
	}
	put(t, store, session.Record{Main: "working", Turn: "t2"})
	time.Sleep(3 * waitPoll)
	put(t, store, session.Record{Main: "idle", Turn: "t2"})
	if rec := <-got; rec.State != "idle" || rec.Turn != "t2" {
		t.Fatalf("Wait = %+v", rec)
	}
}

// soon is how soon a wait wakes for a record the kernel tells it changed:
// well within the polls it replaces.
const soon = 100 * time.Millisecond

// exitSoon is how soon a wait ends with its session's process, the kernel
// telling it: the wake, then a look that the process runs no more, which
// reads one process on Linux and the whole table through ps elsewhere.
func exitSoon() time.Duration {
	if runtime.GOOS == "linux" {
		return soon
	}
	return livenessInterval / 4
}

// sleeper starts a process that runs until the test ends or kills it.
func sleeper(t *testing.T) *exec.Cmd {
	t.Helper()
	child := exec.Command("sleep", "60")
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = child.Process.Kill()
		_ = child.Wait()
	})
	return child
}

// waiting runs wait, gives it time to look once, and returns what it
// returns, and how long after change it did.
func waiting[T any](t *testing.T, wait func() T, change func()) (T, time.Duration) {
	t.Helper()
	got := make(chan T, 1)
	go func() { got <- wait() }()
	time.Sleep(50 * time.Millisecond)
	select {
	case v := <-got:
		t.Fatalf("the wait returned before the change: %+v", v)
	default:
	}
	start := time.Now()
	change()
	select {
	case v := <-got:
		return v, time.Since(start)
	case <-time.After(5 * time.Second):
		t.Fatal("the wait did not return")
		var none T
		return none, 0
	}
}

type waited struct {
	rec     WaitResult
	reached []Reached
	err     error
}

// A wait returns as soon as the record it waits on reaches the state, alone
// or among others.
func TestWaitReturnsAtOnceWhenTheRecordChanges(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	s2 := Session{ID: "s2", Agent: "claude"}
	if err := store.Put(ctx, session.Record{Agent: "claude", ID: "s2", Main: "working", Turn: "t1"}); err != nil {
		t.Fatal(err)
	}
	put(t, store, session.Record{Main: "working", Turn: "t1"})
	got, d := waiting(t, func() waited {
		rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}})
		return waited{rec: rec, err: err}
	}, func() { put(t, store, session.Record{Main: "idle", Turn: "t1"}) })
	t.Logf("Wait: returned %s after the record changed", d)
	if got.err != nil || got.rec.State != "idle" || d > soon {
		t.Fatalf("Wait = %+v, %v, after %s", got.rec, got.err, d)
	}

	put(t, store, session.Record{Main: "working", Turn: "t2"})
	awaited := []Awaited{{Session: s1, States: []string{"idle"}}, {Session: s2, States: []string{"idle"}}}
	got, d = waiting(t, func() waited {
		reached, err := WaitMany(ctx, store, awaited, false)
		return waited{reached: reached, err: err}
	}, func() { put(t, store, session.Record{Main: "idle", Turn: "t2"}) })
	t.Logf("WaitMany: returned %s after a record changed", d)
	if got.err != nil || len(got.reached) != 1 || got.reached[0].Session.ID != s1.ID || d > soon {
		t.Fatalf("WaitMany = %+v, %v, after %s", got.reached, got.err, d)
	}
}

// A wait ends as soon as its session's process exits, though its record
// stays: alone or among others.
func TestWaitEndsAtOnceWithTheProcess(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	alone := sleeper(t)
	put(t, store, session.Record{Main: "working", Turn: "t1", Host: session.Host{PID: alone.Process.Pid}})
	got, d := waiting(t, func() waited {
		rec, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}})
		return waited{rec: rec, err: err}
	}, func() { _ = alone.Process.Kill() })
	t.Logf("Wait: ended %s after the process exited", d)
	if !errors.Is(got.err, ErrEnded) || d > exitSoon() {
		t.Fatalf("Wait = %v, after %s; want ErrEnded within %s", got.err, d, exitSoon())
	}

	among := sleeper(t)
	put(t, store, session.Record{Main: "working", Turn: "t1", Host: session.Host{PID: among.Process.Pid}})
	if err := store.Put(ctx, session.Record{Agent: "claude", ID: "s2", Main: "working", Turn: "t1"}); err != nil {
		t.Fatal(err)
	}
	awaited := []Awaited{{Session: s1, States: []string{"idle"}}, {Session: Session{ID: "s2", Agent: "claude"}, States: []string{"idle"}}}
	got, d = waiting(t, func() waited {
		reached, err := WaitMany(ctx, store, awaited, false)
		return waited{reached: reached, err: err}
	}, func() { _ = among.Process.Kill() })
	t.Logf("WaitMany: ended %s after a process exited", d)
	if got.err != nil || len(got.reached) != 1 || !got.reached[0].Ended || d > exitSoon() {
		t.Fatalf("WaitMany = %+v, %v, after %s; want s1 ended within %s", got.reached, got.err, d, exitSoon())
	}
}

// No turn is reported at the grace's end, not at the next look after it.
func TestWaitReportsNoTurnAtTheGrace(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	put(t, store, session.Record{Main: "idle", Turn: "t0", Sent: time.Now()})
	turn, grace := "t0", 50*time.Millisecond
	start := time.Now()
	_, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}, Prompted: &turn, Grace: grace})
	d := time.Since(start)
	t.Logf("no turn reported %s after the wait began, of a %s grace", d, grace)
	if !errors.Is(err, ErrNoTurn) || d < grace || d > grace+soon {
		t.Fatalf("Wait = %v after %s; want ErrNoTurn at %s", err, d, grace)
	}
}

func openFiles(t *testing.T) int {
	t.Helper()
	entries, err := os.ReadDir("/dev/fd")
	if err != nil {
		t.Skipf("no /dev/fd to count descriptors: %v", err)
	}
	return len(entries)
}

// baseline counts the goroutines and descriptors there are, once the
// runtime's poller, which stays, has started.
func baseline(t *testing.T) (goroutines, files int) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	r.Close()
	w.Close()
	return runtime.NumGoroutine(), openFiles(t)
}

// A wait that returned leaves no goroutine or descriptor behind, though
// the context it was given goes on, and the process it watched runs.
func TestWaitLeavesNothingBehind(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	store := session.Store{Dir: t.TempDir()}
	host := sleeper(t)
	put(t, store, session.Record{Main: "idle", Turn: "t1", Host: session.Host{PID: host.Process.Pid}})
	goroutines, files := baseline(t)
	for range 5 {
		put(t, store, session.Record{Main: "working", Turn: "t1", Host: session.Host{PID: host.Process.Pid}})
		got, _ := waiting(t, func() error {
			_, err := Wait(ctx, store, s1, WaitOptions{States: []string{"idle"}})
			return err
		}, func() {
			put(t, store, session.Record{Main: "idle", Turn: "t1", Host: session.Host{PID: host.Process.Pid}})
		})
		if got != nil {
			t.Fatal(got)
		}
		if _, err := WaitMany(ctx, store, []Awaited{{Session: s1, States: []string{"idle"}}}, true); err != nil {
			t.Fatal(err)
		}
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		g, f := runtime.NumGoroutine(), openFiles(t)
		if g <= goroutines && f <= files {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("left %d goroutines and %d descriptors behind", g-goroutines, f-files)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
