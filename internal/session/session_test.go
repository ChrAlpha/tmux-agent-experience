package session

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
)

var t0 = time.Unix(100, 0).UTC()

// play applies events in order, starting from a main-agent turn p1.
func play(t *testing.T, trs ...adapter.Transition) Record {
	t.Helper()
	cur := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Working, Turn: "p1", Since: t0}
	for _, tr := range trs {
		cur, _ = Apply(cur, tr, t0)
	}
	return cur
}

func askFor(agent, tool string) adapter.Transition {
	p := adapter.Prompt{Agent: agent, Tool: tool}
	return adapter.Transition{Action: adapter.Ask, Prompt: p}
}

// reminder is the main agent's permission_prompt notification.
func reminder() adapter.Transition {
	tr := askFor("", "")
	tr.Reminder = true
	return tr
}

func startOf(agent, tool, call string) adapter.Transition {
	return adapter.Transition{Action: adapter.Start, Call: adapter.Call{Agent: agent, Tool: tool, ID: call}}
}

func finishOf(agent, tool, call string) adapter.Transition {
	return adapter.Transition{Action: adapter.Finish, Call: adapter.Call{Agent: agent, Tool: tool, ID: call}}
}

func settleOf(agent string) adapter.Transition {
	return adapter.Transition{Action: adapter.Settle, Call: adapter.Call{Agent: agent}}
}

func spawnOf(agent string) adapter.Transition {
	return adapter.Transition{Action: adapter.Spawn, Call: adapter.Call{Agent: agent}}
}

func reapOf(agent string) adapter.Transition {
	return adapter.Transition{Action: adapter.Reap, Call: adapter.Call{Agent: agent}}
}

func stopWith(tasks ...string) adapter.Transition {
	return adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p1", Background: &tasks}
}

var (
	codexStop = adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p1"}
	submit    = adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "p2", KeepSubagents: true}
)

// answerOf is a call of tool by agent that ran and finished.
func answerOf(agent, tool string) adapter.Transition { return finishOf(agent, tool, "x-"+agent+tool) }

func is(t *testing.T, rec Record, state, kind string) {
	t.Helper()
	if rec.State() != state || rec.Kind() != kind {
		t.Fatalf("state %s/%s, want %s/%s: %+v", rec.State(), rec.Kind(), state, kind, rec)
	}
}

// A failed turn keeps why it failed until the next Set; a compaction
// qualifies a working turn and ends with the turn it belongs to.
func TestFailureReasonAndCompaction(t *testing.T) {
	failed := play(t, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Kind: adapter.KindError, Reason: "model_not_found", Turn: "p1"})
	is(t, failed, adapter.Idle, adapter.KindError)
	if failed.Reason != "model_not_found" || failed.Reports().Reason != "model_not_found" {
		t.Fatalf("failure reason = %q, report %+v", failed.Reason, failed.Reports())
	}
	if next, _ := Apply(failed, submit, t0); next.Reason != "" {
		t.Fatalf("the next turn kept the failure reason %q", next.Reason)
	}

	compacting := play(t, adapter.Transition{Action: adapter.Set, State: adapter.Working, Kind: adapter.KindCompacting, Turn: "p1", KeepSubagents: true})
	is(t, compacting, adapter.Working, adapter.KindCompacting)
	if worked, _ := Apply(compacting, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "p1", KeepSubagents: true}, t0); worked.Kind() != "" {
		t.Fatalf("the turn after a compaction kept kind %q", worked.Kind())
	}
	if idle, _ := Apply(compacting, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p1", KeepSubagents: true}, t0); idle.State() != adapter.Idle {
		t.Fatalf("a manual compaction left %s", idle.State())
	}

	// A failed compaction ends one that was marked, and nothing otherwise.
	marked := play(t, adapter.Transition{Action: adapter.Set, State: adapter.Working, Kind: adapter.KindCompacting, Turn: "p1", KeepSubagents: true})
	if failed, _ := Apply(marked, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p1", OnlyCompacting: true}, t0); failed.State() != adapter.Idle || failed.Kind() != "" {
		t.Fatalf("a failed compaction left %s/%s", failed.State(), failed.Kind())
	}
	working := play(t, submit)
	if same, changed := Apply(working, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p1", OnlyCompacting: true}, t0); changed || same.State() != working.State() {
		t.Fatal("a failed compaction that was not marked changed the session")
	}
}

func TestUnrelatedCompletionKeepsPromptOpen(t *testing.T) {
	// Subagent B waits for Bash approval while subagent A finishes its own Bash.
	is(t, play(t, askFor("B", "Bash"), answerOf("A", "Bash")), adapter.Blocked, adapter.KindPermission)
	is(t, play(t, askFor("B", "Bash"), answerOf("B", "Read")), adapter.Blocked, adapter.KindPermission)
	is(t, play(t, askFor("B", "Bash"), answerOf("B", "Bash")), adapter.Working, "")
}

func TestQueuedPromptsBlockUntilAllAreAnswered(t *testing.T) {
	is(t, play(t, askFor("A", "Bash"), askFor("", "AskUserQuestion"), answerOf("A", "Bash")), adapter.Blocked, adapter.KindQuestion)
	is(t, play(t, askFor("A", "Bash"), askFor("", "AskUserQuestion"), answerOf("A", "Bash"), answerOf("", "AskUserQuestion")), adapter.Working, "")
}

func TestUnnamedPrompt(t *testing.T) {
	// A sandboxed command's network request: only a notification, no
	// PermissionRequest. The command's completion answers it.
	is(t, play(t, reminder()), adapter.Blocked, adapter.KindPermission)
	is(t, play(t, reminder(), answerOf("", "Bash")), adapter.Working, "")
	// The notification may not name the subagent whose command asked.
	is(t, play(t, reminder(), answerOf("X", "Bash")), adapter.Working, "")
	// Repeating a pending PermissionRequest adds nothing.
	is(t, play(t, askFor("A", "Bash"), reminder(), answerOf("A", "Bash")), adapter.Working, "")
	// Outside a turn it is noise.
	idle := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Since: t0}
	if _, changed := Apply(idle, reminder(), t0); changed {
		t.Fatal("notification blocked an idle session")
	}
}

func TestUnnamedPermissionRequestBlocksAnywhere(t *testing.T) {
	// A permission request without a tool name is a prompt even as the first
	// event of a session; the next completion answers it.
	rec, changed := Apply(Record{Agent: proc.Codex, ID: "s1"}, askFor("", ""), t0)
	if !changed {
		t.Fatal("no change")
	}
	is(t, rec, adapter.Blocked, adapter.KindPermission)
	rec, _ = Apply(rec, answerOf("", "shell"), t0)
	is(t, rec, adapter.Working, "")
}

func TestTurnEventsCloseEveryPrompt(t *testing.T) {
	rec := play(t, askFor("A", "Bash"), askFor("B", "Bash"), stopWith())
	is(t, rec, adapter.Idle, "")
	if rec.Pending() != nil {
		t.Fatalf("Stop left prompts: %+v", rec)
	}
}

func TestTurnStartConfirmsSubmittedPrompt(t *testing.T) {
	cur := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Sent: time.Unix(200, 0).UTC(), Since: t0}
	idle := adapter.Transition{Action: adapter.Set, State: adapter.Idle}
	if rec, _ := Apply(cur, idle, t0); rec.Sent.IsZero() {
		t.Fatal("idle notification dropped the submitted marker")
	}
	if rec, _ := Apply(cur, submit, t0); !rec.Sent.IsZero() {
		t.Fatal("turn start kept the submitted marker")
	}
}

func TestParallelCallsOfOneToolKeepItsPromptOpen(t *testing.T) {
	// Claude 2.1.317, two parallel Reads, one outside the project. The
	// permission request names no call; the allowed Read finishes first.
	for name, order := range map[string][]adapter.Transition{
		"both started first":              {startOf("", "Read", "r1"), startOf("", "Read", "r2"), askFor("", "Read"), finishOf("", "Read", "r1")},
		"asked before the second started": {startOf("", "Read", "r1"), askFor("", "Read"), startOf("", "Read", "r2"), finishOf("", "Read", "r2")},
	} {
		if rec := play(t, order...); rec.State() != adapter.Blocked || len(rec.Pending()) != 1 {
			t.Errorf("%s: the allowed call released the prompt: %+v", name, rec)
		}
		rec := play(t, append(order, finishOf("", "Read", "r2"), finishOf("", "Read", "r1"))...)
		if rec.State() != adapter.Working || rec.Pending() != nil || rec.Calls != nil {
			t.Errorf("%s: both calls over, still %+v", name, rec)
		}
	}
}

func TestFinishBeforeStartLeavesNoRunningCall(t *testing.T) {
	// Claude runs PostToolUse hooks of parallel calls concurrently; one may
	// be applied before its PreToolUse.
	rec := play(t, finishOf("", "Read", "r1"), startOf("", "Read", "r1"), askFor("", "Read"), finishOf("", "Read", "r2"))
	is(t, rec, adapter.Working, "")
	if rec.Calls != nil {
		t.Fatalf("a finished call runs again: %+v", rec)
	}
}

func TestSettleClosesTheAgentsPrompts(t *testing.T) {
	// A call denied with Esc reports no PostToolUse; its batch still resolves.
	rec := play(t, startOf("w", "Bash", "b1"), askFor("w", "Bash"), settleOf("w"))
	is(t, rec, adapter.Working, "")
	if rec.Calls != nil {
		t.Fatalf("calls left: %+v", rec)
	}
	// Another agent's batch says nothing about it.
	is(t, play(t, startOf("w", "Bash", "b1"), askFor("w", "Bash"), settleOf("")), adapter.Blocked, adapter.KindPermission)
}

func TestClaudeBackgroundWorkerOutlivesTheTurn(t *testing.T) {
	// Claude 2.1.317: a background worker asks, then the main agent stops
	// with the worker still listed as running.
	asked := []adapter.Transition{spawnOf("w"), startOf("w", "Bash", "b1"), askFor("w", "Bash"), askFor("", "Read"), stopWith("w")}
	rec := play(t, asked...)
	is(t, rec, adapter.Blocked, adapter.KindPermission)
	if len(rec.Pending()) != 1 || rec.Pending()[0].Agent != "w" {
		t.Fatalf("Stop kept the wrong prompts: %+v", rec)
	}
	// Answered: back to background work, not to a turn.
	is(t, play(t, append(asked, finishOf("w", "Bash", "b1"))...), adapter.Working, adapter.KindBackground)
	// A new turn of the main agent keeps it too.
	rec = play(t, append(asked, submit)...)
	is(t, rec, adapter.Blocked, adapter.KindPermission)
	if rec.Turn != "p2" {
		t.Fatalf("turn %q", rec.Turn)
	}
	// A Stop that no longer lists the worker ends it.
	rec = play(t, append(asked, stopWith())...)
	is(t, rec, adapter.Idle, "")
	if rec.Pending() != nil || rec.Calls != nil || rec.Background != nil {
		t.Fatalf("final Stop left %+v", rec)
	}
}

func TestCodexDelegationStartsAtSampling(t *testing.T) {
	rec := Record{Agent: proc.Codex, ID: "s1", Main: adapter.Idle, Turn: "previous", Sent: t0}
	rec.Owe(eventlog.Actor{Agent: proc.Claude, Session: "a1"}, eventlog.OweFinal, 1, t0)
	sample := func(fields string) {
		t.Helper()
		p, err := adapter.Decode([]byte(`{"hook_event_name":"PreModelRequest","session_id":"s1",` + fields + `}`))
		if err != nil {
			t.Fatal(err)
		}
		rec, _ = Apply(rec, adapter.Map(proc.Codex, p), t0.Add(time.Second))
	}
	sample(`"turn_id":"sub","agent_id":"worker","kind":"sampling"`)
	sample(`"turn_id":"compact","kind":"background_compaction"`)
	if rec.Turn != "previous" || rec.State() != adapter.Idle || rec.Sent.IsZero() {
		t.Fatalf("unrelated work confirmed delivery: %+v", rec)
	}
	sample(`"turn_id":"next","kind":"sampling"`)
	is(t, rec, adapter.Working, "")
	if rec.Turn != "next" || !rec.Sent.IsZero() || len(rec.Owes) != 1 || rec.Owes[0].Turn != "next" {
		t.Fatalf("delegation did not bind its turn: %+v", rec)
	}
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "next"}, t0.Add(time.Minute))
	if !Collected(rec.Answered, "next", rec.Kind()) || len(rec.Owes) != 0 {
		t.Fatalf("delegated answer was not collected: %+v", rec)
	}
	sample(`"turn_id":"next","kind":"sampling"`)
	is(t, rec, adapter.Idle, "")
	sample(`"turn_id":"legacy"`)
	is(t, rec, adapter.Working, "")
}

func TestCodexSubagentOutlivesTheTurn(t *testing.T) {
	// Codex 0.166: the main agent's Stop arrives before SubagentStart, and
	// lists no background work.
	rec := play(t, codexStop, spawnOf("a1"))
	is(t, rec, adapter.Working, adapter.KindBackground)
	is(t, play(t, codexStop, spawnOf("a1"), askFor("a1", "Bash")), adapter.Blocked, adapter.KindPermission)
	rec = play(t, codexStop, spawnOf("a1"), askFor("a1", "Bash"), reapOf("a1"))
	is(t, rec, adapter.Idle, "")
	if !rec.ShowsSubagent("a1") {
		t.Fatal("a finished subagent is forgotten; the TUI may still show it")
	}
}

func TestSubagentTurnsDoNotReplaceTheMainTurn(t *testing.T) {
	sub := spawnOf("a1")
	sub.Turn = "sub-turn"
	start := startOf("a1", "Bash", "c1")
	start.Turn = "sub-turn"
	if rec := play(t, sub, start); rec.Turn != "p1" {
		t.Fatalf("turn %q, want the main agent's p1", rec.Turn)
	}
}

func TestFreshSessionDropsBackground(t *testing.T) {
	start := adapter.Transition{Action: adapter.Set, State: adapter.Idle, Fresh: true}
	is(t, play(t, codexStop, spawnOf("a1"), start), adapter.Idle, "")
}

func TestCallStartedMidTurnShowsWorking(t *testing.T) {
	// tmag installed while a turn ran: the first event it sees is a call.
	rec, _ := Apply(Record{Agent: proc.Codex, ID: "s1"}, startOf("", "Bash", "c1"), t0)
	is(t, rec, adapter.Working, "")
	rec, _ = Apply(Record{Agent: proc.Codex, ID: "s1"}, startOf("a1", "Bash", "c1"), t0)
	is(t, rec, adapter.Unknown, "")
}

func TestQueuedPromptRunsWithoutItsOwnSubmit(t *testing.T) {
	// Claude reports a prompt queued during a turn with that turn's id; once
	// the turn stops, the queued prompt runs without another UserPromptSubmit.
	// Its first call shows the session at work again.
	stopped := play(t, stopWith())
	is(t, stopped, adapter.Idle, "")
	start := startOf("", "Bash", "c9")
	start.Turn = "p9"
	rec, _ := Apply(stopped, start, t0)
	is(t, rec, adapter.Working, "")
	if rec.Turn != "p9" {
		t.Fatalf("turn %q", rec.Turn)
	}
}

func TestLateIdleNotification(t *testing.T) {
	idle := adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p1", Late: true}
	// About this turn: it ended without Stop.
	is(t, play(t, idle), adapter.Idle, "")
	// About the turn before: the session has moved on.
	rec := play(t, submit, idle)
	is(t, rec, adapter.Working, "")
	// Without a turn it cannot be placed: it changes nothing.
	idle.Turn = ""
	is(t, play(t, idle), adapter.Working, "")
	// A turnless Set that is not late keeps the turn it cannot replace.
	turnless := adapter.Transition{Action: adapter.Set, State: adapter.Idle}
	if rec = play(t, turnless); rec.State() != adapter.Idle || rec.Turn != "p1" {
		t.Fatalf("turnless Set left %+v", rec)
	}
}

func TestSinceChangesWithTheReportedState(t *testing.T) {
	later := t0.Add(time.Minute)
	rec, changed := Apply(play(t), startOf("", "Read", "r1"), later)
	if !changed || !rec.Since.Equal(t0) {
		t.Fatalf("call bookkeeping moved since: %+v", rec)
	}
	if rec, _ = Apply(rec, askFor("", "Read"), later); !rec.Since.Equal(later) {
		t.Fatalf("blocking did not move since: %+v", rec)
	}
}

func TestStore(t *testing.T) {
	ctx := context.Background()
	s := Store{Dir: t.TempDir()}
	rec := play(t, askFor("", "Bash"))
	if err := s.Put(ctx, rec); err != nil {
		t.Fatal(err)
	}
	got, ok, err := s.Get(ctx, proc.Claude, "s1")
	if err != nil || !ok || !got.Same(rec) {
		t.Fatalf("Get = %+v, %v, %v", got, ok, err)
	}
	all, faults, err := s.All(ctx)
	if err != nil || len(all) != 1 || len(faults) != 0 {
		t.Fatalf("All = %+v, %v, %v", all, faults, err)
	}
	if err := s.Delete(ctx, proc.Claude, "s1"); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := s.Get(ctx, proc.Claude, "s1"); ok {
		t.Fatal("deleted session still there")
	}
	for _, id := range []string{"", "../x", "a/b", ".hidden"} {
		if err := s.Put(ctx, Record{Agent: proc.Claude, ID: id}); err == nil {
			t.Errorf("Put accepted id %q", id)
		}
	}
	for _, agent := range []string{"bash", "../x", "Gemini", ""} {
		if err := s.Put(ctx, Record{Agent: agent, ID: "s1"}); err == nil {
			t.Errorf("Put accepted agent %q", agent)
		}
	}
	// A declared agent's sessions are kept beside the others, after them.
	for _, r := range []Record{{Agent: "gemini", ID: "g1"}, {Agent: proc.Pi, ID: "p1"}} {
		if err := s.Put(ctx, r); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Join(s.Dir, "sessions", "bash"), 0o700); err != nil {
		t.Fatal(err)
	}
	all, faults, err = s.All(ctx)
	if err != nil || len(faults) != 0 || len(all) != 2 || all[0].Agent != proc.Pi || all[1].Agent != "gemini" {
		t.Fatalf("All = %+v, %v, %v", all, faults, err)
	}
}

func TestEventsReportTheWholeSession(t *testing.T) {
	dir := t.TempDir()
	s, log := Store{Dir: dir}, eventlog.Open(dir)
	ctx := context.Background()
	last := func() eventlog.Event {
		all, err := log.Since(ctx, 0)
		if err != nil || len(all) == 0 {
			t.Fatalf("events: %v %v", all, err)
		}
		return all[len(all)-1]
	}

	rec, _ := Apply(Record{Agent: proc.Codex, ID: "s1", Cwd: "/a", Host: Host{PID: 9, Role: proc.Service}, Transcript: "/t.jsonl"},
		adapter.Transition{Action: adapter.Set, State: adapter.Idle}, t0)
	if err := s.Save(ctx, log, Record{}, rec, eventlog.Event{Event: "SessionStart"}); err != nil {
		t.Fatal(err)
	}
	ev := last()
	if ev.Cwd != "/a" || ev.Runtime != "service" || ev.Transcript == nil ||
		*ev.Transcript != (eventlog.Transcript{Path: "/t.jsonl", Format: "codex-rollout"}) || ev.Subagents != nil {
		t.Fatalf("first event = %+v", ev)
	}

	// Each of these changes nothing but what an event reports, and is logged.
	moved := rec
	moved.Cwd = "/b"
	if err := s.Save(ctx, log, rec, moved, eventlog.Event{Event: "PreToolUse"}); err != nil || last().Event != "PreToolUse" || last().Cwd != "/b" {
		t.Fatalf("cwd change: %v %+v", err, last())
	}
	spawned, _ := Apply(moved, spawnOf("a1"), t0)
	if err := s.Save(ctx, log, moved, spawned, eventlog.Event{Event: "SubagentStart"}); err != nil || strings.Join(last().Subagents, ",") != "a1" {
		t.Fatalf("subagent start: %v %+v", err, last())
	}
	reaped, _ := Apply(spawned, reapOf("a1"), t0)
	if err := s.Save(ctx, log, spawned, reaped, eventlog.Event{Event: "SubagentStop"}); err != nil || last().Event != "SubagentStop" || last().Subagents != nil {
		t.Fatalf("subagent stop: %v %+v", err, last())
	}
	// A subagent's tool call changes the record but nothing an event reports.
	before := last().Seq
	called, _ := Apply(reaped, startOf("a2", "Bash", "c1"), t0)
	if err := s.Save(ctx, log, reaped, called, eventlog.Event{Event: "PreToolUse"}); err != nil || last().Seq != before {
		t.Fatalf("a call alone was logged: %v %+v", err, last())
	}
	if stored, _, _ := s.Get(ctx, proc.Codex, "s1"); len(stored.Calls) != 1 {
		t.Fatalf("the call was not stored: %+v", stored)
	}
}

// A call keeps the time its start was seen, and oh-my-pi's ask tool goes by
// the name oh-my-pi gives it.
func TestCallsSayWhatRunsSince(t *testing.T) {
	later := t0.Add(time.Minute)
	rec, _ := Apply(Record{Agent: proc.OMP, ID: "s1"}, adapter.Transition{Action: adapter.Start, Call: adapter.Call{Tool: "@ask", ID: "c1"}}, t0)
	rec, _ = Apply(rec, startOf("", "bash", "c2"), later)
	rec, _ = Apply(rec, startOf("", "bash", "c2"), later.Add(time.Minute)) // a repeated start
	want := []Call{{Tool: "ask", Since: t0.UTC()}, {Tool: "bash", Since: later.UTC()}}
	if got := rec.Running(); !reflect.DeepEqual(got, want) {
		t.Fatalf("Running = %+v, want %+v", got, want)
	}
	if got := (Record{Agent: "acme", Calls: []adapter.Call{{Tool: "@ask", ID: "c1"}}}).Running(); got[0].Tool != "@ask" {
		t.Fatalf("a declared agent's tool renamed: %+v", got)
	}
}

func TestMainAgentReportClearsAnInterrupt(t *testing.T) {
	rec := play(t)
	rec.Halted = t0
	if sub, _ := Apply(rec, startOf("a1", "Read", "r1"), t0); sub.Halted.IsZero() {
		t.Fatal("a subagent's call cleared the interrupt")
	}
	if idle, _ := Apply(rec, stopWith(), t0); !idle.Halted.IsZero() {
		t.Fatal("the main agent's Stop left the interrupt standing")
	}
}

func TestMainAgentReportClearsQueued(t *testing.T) {
	rec := play(t)
	rec.Queued = t0
	if sub, _ := Apply(rec, startOf("a1", "Read", "r1"), t0); sub.Queued.IsZero() {
		t.Fatal("a subagent's call cleared the queued mark")
	}
	if idle, _ := Apply(rec, stopWith(), t0); !idle.Queued.IsZero() {
		t.Fatal("the main agent's Stop left the queued mark standing")
	}
	// Clearing it alone is a change to store even when the state reports the
	// same session.
	cur := play(t)
	cur.Queued = t0
	next, changed := Apply(cur, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "p1"}, t0)
	if !changed || !next.Queued.IsZero() {
		t.Fatalf("a report that only cleared queued changed %v: %+v", changed, next)
	}
}

// A request answered through tmag is tmag's synthetic transition, not the
// main agent reporting: the queued mark stands until the agent's next hook.
func TestSyntheticAnswerKeepsQueued(t *testing.T) {
	main := adapter.Prompt{Tool: "Bash"}
	sub := adapter.Prompt{Agent: "a1", Tool: "Bash"}
	rec := Record{
		Agent: proc.Claude, ID: "s1", Main: adapter.Working, Turn: "t1", Since: t0, Queued: t0,
		Requests: []Request{{ID: "r1", Prompt: main, Since: t0}, {ID: "r2", Prompt: sub, Since: t0}},
	}
	for _, id := range []string{"r1", "r2"} {
		got, _ := Apply(rec, adapter.Transition{Action: adapter.Answer, Request: id, Synthetic: true}, t0)
		if got.Queued.IsZero() {
			t.Errorf("answering request %s cleared queued", id)
		}
	}
	if got, _ := Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "t1"}, t0); !got.Queued.IsZero() {
		t.Fatal("a main-agent report left queued standing")
	}
}

func TestRecordComparesTheInbox(t *testing.T) {
	rec := play(t)
	with := rec
	with.Inbox = &Inbox{Path: "/tmp/claude.sock", PID: 10, Start: "s10"}
	if with.Same(rec) {
		t.Fatal("an inbox does not make a record different")
	}
	same := with
	same.Inbox = &Inbox{Path: "/tmp/claude.sock", PID: 10, Start: "s10"}
	if !same.Same(with) {
		t.Fatal("equal inboxes make records different")
	}
}

func TestRequestsNameOpenPrompts(t *testing.T) {
	ask := func(tool, id string, waits bool) adapter.Transition {
		tr := askFor("", tool)
		tr.Request, tr.Waits = id, waits
		return tr
	}
	ids := func(rec Record) string {
		var out []string
		for _, q := range rec.Requests {
			out = append(out, q.ID)
		}
		return strings.Join(out, ",")
	}

	// A plain hook names a new prompt, not one already open.
	rec := play(t, ask("Bash", "r1", false), ask("Bash", "r2", false))
	if ids(rec) != "r1" {
		t.Fatalf("requests = %s", ids(rec))
	}
	// An answer hook takes over the name no hook waits on, then adds its own.
	rec, _ = Apply(rec, ask("Bash", "h1", true), t0)
	rec, _ = Apply(rec, ask("Bash", "h2", true), t0)
	if ids(rec) != "h1,h2" || !rec.Requests[0].Hook {
		t.Fatalf("requests = %+v", rec.Requests)
	}
	// They close with their prompt.
	rec, _ = Apply(rec, finishOf("", "Bash", "b1"), t0)
	if len(rec.Requests) != 0 || len(rec.Pending()) != 0 {
		t.Fatalf("after the call: %+v", rec.Requests)
	}

	plan := play(t, ask("ExitPlanMode", "p1", true), ask("AskUserQuestion", "q1", true))
	refs := plan.RequestRefs()
	if len(refs) != 2 || refs[0].Kind != "plan" || refs[1].Kind != "question" || refs[1].Tool != "AskUserQuestion" {
		t.Fatalf("refs = %+v", refs)
	}
	if plan.Reports().Requests != "p1\nq1" {
		t.Fatalf("report = %+v", plan.Reports())
	}
	var ev eventlog.Event
	plan.Report(&ev)
	if len(ev.Requests) != 2 || ev.Requests[0].ID != "p1" {
		t.Fatalf("event requests = %+v", ev.Requests)
	}
	if id := NewRequestID(); len(id) != 12 || id == NewRequestID() {
		t.Fatalf("request id %q", id)
	}
}

func TestRequestIsAboutTheOneCallItCanBe(t *testing.T) {
	ask := func(agent, tool, id string) adapter.Transition {
		tr := askFor(agent, tool)
		tr.Request = id
		return tr
	}
	call := func(rec Record) string { return rec.Requests[0].Call }

	// One running call of the tool: the request is about it.
	rec := play(t, startOf("", "Bash", "a"), ask("", "Bash", "r1"))
	if call(rec) != "a" {
		t.Fatalf("request = %+v", rec.Requests)
	}
	// Approved in the terminal, a still runs; b asks next. Either may be
	// asking now, so the request is about neither.
	rec = play(t, startOf("", "Bash", "a"), ask("", "Bash", "r1"), startOf("", "Bash", "b"), ask("", "Bash", "r1"))
	if len(rec.Requests) != 1 || call(rec) != "" {
		t.Fatalf("request = %+v", rec.Requests)
	}
	// a finished, b asks: the request is about b from now on.
	rec = play(t, startOf("", "Bash", "a"), ask("", "Bash", "r1"), startOf("", "Bash", "b"), finishOf("", "Bash", "a"), ask("", "Bash", "r1"))
	if call(rec) != "b" {
		t.Fatalf("request = %+v", rec.Requests)
	}
	// Another tool's call, or another agent's, is no candidate.
	rec = play(t, startOf("", "Bash", "a"), startOf("", "write_stdin", "w"), startOf("sub", "Bash", "s"), ask("", "Bash", "r1"))
	if call(rec) != "a" {
		t.Fatalf("request = %+v", rec.Requests)
	}
	// An Ask that names its call is about that call.
	tr := ask("", "AskUserQuestion", "q1")
	tr.Call = adapter.Call{Tool: "AskUserQuestion", ID: "q"}
	if rec = play(t, startOf("", "AskUserQuestion", "x"), tr); call(rec) != "q" {
		t.Fatalf("request = %+v", rec.Requests)
	}
	// No running call: about none known.
	if rec = play(t, ask("", "Bash", "r1")); call(rec) != "" {
		t.Fatalf("request = %+v", rec.Requests)
	}
}

func TestAnsweringARequestClosesItsPromptOnce(t *testing.T) {
	ask := func(id string) adapter.Transition {
		tr := askFor("", "Bash")
		tr.Request, tr.Waits = id, true
		return tr
	}
	answered := func(id string) adapter.Transition { return adapter.Transition{Action: adapter.Answer, Request: id} }
	// Two dialogs for equal prompts: the first answer leaves the other open.
	rec := play(t, ask("h1"), ask("h2"))
	rec, _ = Apply(rec, answered("h1"), t0)
	if len(rec.Requests) != 1 || rec.Requests[0].ID != "h2" {
		t.Fatalf("after one answer: %+v", rec.Requests)
	}
	is(t, rec, adapter.Blocked, adapter.KindPermission)
	rec, _ = Apply(rec, answered("h2"), t0)
	if len(rec.Requests) != 0 || len(rec.Pending()) != 0 {
		t.Fatalf("after both answers: %+v", rec.Requests)
	}
	is(t, rec, adapter.Working, "")
	if _, changed := Apply(rec, answered("h2"), t0); changed {
		t.Fatal("answering a closed request changed the session")
	}

	// A prompt another request still waits on keeps its place: answering
	// the first of its requests leaves the session blocked on it, as before.
	question := func(id string) adapter.Transition {
		tr := askFor("", "AskUserQuestion")
		tr.Request, tr.Waits = id, true
		return tr
	}
	rec = play(t, question("q1"), ask("q2"), question("q3"))
	is(t, rec, adapter.Blocked, adapter.KindQuestion)
	rec, _ = Apply(rec, answered("q1"), t0)
	is(t, rec, adapter.Blocked, adapter.KindQuestion)
	if p := rec.Pending(); len(p) != 2 || p[0].Tool != "AskUserQuestion" || len(rec.Requests) != 2 || rec.Requests[0].ID != "q3" {
		t.Fatalf("after answering the question's first request: %+v", rec.Requests)
	}
}

func TestShownBounds(t *testing.T) {
	for _, valid := range []Shown{
		{Server: "/tmp/tmux-1000/default", Pane: "%12", PID: 42, Start: "Mon Nov  3 09:12:22 2026"},
		{Server: "/tmp/tmux-1000/default", Pane: "%12", PID: 42},
	} {
		if !valid.Valid() {
			t.Errorf("a pane a hook could prove is invalid: %+v", valid)
		}
	}
	for _, s := range []Shown{
		{Server: "", Pane: "%1", PID: 1, Start: "1"},
		{Server: "/tmp/a\nb", Pane: "%1", PID: 1, Start: "1"},
		{Server: "/tmp/a", Pane: "1", PID: 1, Start: "1"},
		{Server: "/tmp/a", Pane: "%x", PID: 1, Start: "1"},
		{Server: "/tmp/a", Pane: "%1", PID: 0, Start: "1"},
		{Server: "/tmp/a", Pane: "%1", PID: 1, Start: "x}#{run-shell}"},
		{Server: "/tmp/a", Pane: "%1", PID: 1, Start: "%H"},
		{Server: "/tmp/a", Pane: "%1", PID: 1, Start: strings.Repeat("1", maxShownStart+1)},
	} {
		if s.Valid() {
			t.Errorf("invalid pane listed: %+v", s)
		}
	}
}

// A record lists one attachment per pane, the newest last, and a bounded
// number of them: a full record takes no other pane, and drops none.
func TestRecordListsPanes(t *testing.T) {
	var rec Record
	a := Shown{Server: "/tmp/s", Pane: "%1", PID: 10, Start: "1"}
	if !rec.List(a) || rec.List(a) || !rec.Lists(a) {
		t.Fatalf("listing a pane twice: %+v", rec.Shown)
	}
	b := Shown{Server: "/tmp/s", Pane: "%1", PID: 11, Start: "2"}
	if !rec.List(b) || rec.Lists(a) || len(rec.Shown) != 1 {
		t.Fatalf("a pane's new client did not replace its old: %+v", rec.Shown)
	}
	if got, ok := rec.ShownFor(11, "2"); !ok || got != b {
		t.Fatalf("ShownFor = %+v, %v", got, ok)
	}
	for i := range maxShown - 1 {
		if !rec.List(Shown{Server: "/tmp/s", Pane: "%" + strconv.Itoa(100+i), PID: 20 + i, Start: "3"}) {
			t.Fatalf("a record with room refused pane %d", i)
		}
	}
	full := slices.Clone(rec.Shown)
	if rec.List(Shown{Server: "/tmp/s", Pane: "%999", PID: 99, Start: "3"}) || !slices.Equal(rec.Shown, full) {
		t.Fatalf("a full record changed to list another pane: %+v", rec.Shown)
	}
	c := Shown{Server: "/tmp/s", Pane: "%1", PID: 12, Start: "4"}
	if !rec.List(c) || !rec.Lists(c) || rec.Lists(b) || len(rec.Shown) != maxShown {
		t.Fatalf("a full record did not take a listed pane's new client: %+v", rec.Shown)
	}
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle}, t0)
	if len(rec.Shown) != maxShown {
		t.Fatalf("listed %d panes: %+v", len(rec.Shown), rec.Shown)
	}
	if !rec.Unlist("/tmp/s", "%100") || rec.Unlist("/tmp/s", "%999") {
		t.Fatal("unlisting a listed pane, or one never listed")
	}
}

// A hook saves whatever it records of a session beside its state.
func TestSameTellsEveryRecordedFactApart(t *testing.T) {
	base := Record{Agent: proc.Claude, ID: "s1", Cwd: "/w", Host: Host{PID: 10, Start: "s10"}, Transcript: "/t.jsonl",
		Inbox: &Inbox{Path: "/tmp/claude.sock", PID: 10, Start: "s10"}}
	again := base
	again.Inbox = &Inbox{Path: "/tmp/claude.sock", PID: 10, Start: "s10"}
	again.LastHookAt = t0
	if !base.Same(again) {
		t.Fatal("an equal record, contact aside, is not the same")
	}
	for name, change := range map[string]func(*Record){
		"cwd":        func(r *Record) { r.Cwd = "/elsewhere" },
		"host":       func(r *Record) { r.Host.Start = "s11" },
		"transcript": func(r *Record) { r.Transcript = "/u.jsonl" },
		"inbox":      func(r *Record) { r.Inbox = &Inbox{Path: "/tmp/other.sock", PID: 10, Start: "s10"} },
		"no inbox":   func(r *Record) { r.Inbox = nil },
		"permission": func(r *Record) { r.Permission = adapter.PermissionBypass },
		"status":     func(r *Record) { r.StatusFile = "/home/me/.claude/sessions/10.json" },
		"pane":       func(r *Record) { r.List(Shown{Server: "/tmp/s", Pane: "%1", PID: 10, Start: "s10"}) },
		"owes": func(r *Record) {
			r.Owe(eventlog.Actor{Agent: proc.Codex, Session: "a1"}, eventlog.OweReply, 1, t0)
		},
	} {
		next := base
		change(&next)
		if base.Same(next) {
			t.Errorf("a changed %s is the same record", name)
		}
	}
}

func TestFinalAskClosesWithTheTurnItStarted(t *testing.T) {
	asker := eventlog.Actor{Agent: proc.Codex, Session: "a1"}
	rec := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Turn: "p0", Since: t0}
	o := rec.Owe(asker, eventlog.OweFinal, 1, t0)
	rec.Sent = t0

	// The person's turn before it, reported late, binds nothing.
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p0"}, t0)
	if len(rec.Owes) != 1 || rec.Owes[0].Turn != "" {
		t.Fatalf("an idle report bound the ask: %+v", rec.Owes)
	}
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "p1"}, t0.Add(time.Second))
	if len(rec.Owes) != 1 || rec.Owes[0].ID != o.ID || rec.Owes[0].Turn != "p1" {
		t.Fatalf("the turn the ask started is not bound: %+v", rec.Owes)
	}
	// It outlives the ask's window once bound, and a request in the turn.
	rec, _ = Apply(rec, askFor("", "Bash"), t0.Add(time.Minute))
	if len(rec.Owes) != 1 {
		t.Fatalf("a bound ask lapsed: %+v", rec.Owes)
	}
	if rec.Answered != nil {
		t.Fatalf("answered before the turn ended: %+v", rec.Answered)
	}
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p1"}, t0.Add(2*time.Minute))
	if rec.Owes != nil {
		t.Fatalf("the turn ended and the ask is still owed: %+v", rec.Owes)
	}
	if want := (eventlog.Answered{To: asker, Turn: "p1"}); rec.Answered == nil || *rec.Answered != want {
		t.Fatalf("answered = %+v, want %+v", rec.Answered, want)
	}
}

// What a session answered stays until it answers another: the turns after
// the one that answered say it is not about them.
func TestAnAnsweredAskStaysWithTheTurnThatAnsweredIt(t *testing.T) {
	first, second := eventlog.Actor{Agent: proc.Codex, Session: "a1"}, eventlog.Actor{Agent: proc.Pi, Session: "a2"}
	rec := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Turn: "p0", Since: t0}
	rec.Owe(first, eventlog.OweFinal, 1, t0)
	rec.Owe(second, eventlog.OweFinal, 1, t0)
	rec.Sent = t0
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "p1"}, t0.Add(time.Second))
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Kind: adapter.KindError, Reason: "rate_limit", Turn: "p1"}, t0.Add(time.Minute))
	// A failed turn answered both asks too; the oldest names them.
	if want := (eventlog.Answered{To: first, Turn: "p1"}); rec.Answered == nil || *rec.Answered != want || rec.Owes != nil {
		t.Fatalf("answered = %+v, owes %+v", rec.Answered, rec.Owes)
	}
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "p2"}, t0.Add(2*time.Minute))
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p2"}, t0.Add(3*time.Minute))
	if rec.Answered == nil || rec.Answered.Turn != "p1" {
		t.Fatalf("the person's turn changed what was answered: %+v", rec.Answered)
	}
}

// An agent collects the turn that answered its final ask, background work
// that outlives the turn included, unless the turn failed; the turns after
// it are the person's, a turn a reply ask started too.
func TestATurnAnAgentCollects(t *testing.T) {
	asker := eventlog.Actor{Agent: proc.Codex, Session: "a1"}
	rec := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Turn: "p0", Since: t0}
	at := t0
	apply := func(tr adapter.Transition) {
		at = at.Add(time.Second)
		rec, _ = Apply(rec, tr, at)
	}
	set := func(state, kind, turn string) {
		apply(adapter.Transition{Action: adapter.Set, State: state, Kind: kind, Turn: turn})
	}
	collected := func() bool { return Collected(rec.Answered, rec.Turn, rec.Kind()) }

	rec.Owe(asker, eventlog.OweFinal, 1, at)
	rec.Sent = at
	set(adapter.Working, "", "p1")
	if collected() {
		t.Fatal("a turn that runs is collected")
	}
	apply(adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p1", Background: &[]string{"task"}})
	if rec.State() != adapter.Working || !collected() {
		t.Fatalf("the turn that answered, its background still running: %s, collected %v", rec.State(), collected())
	}
	apply(adapter.Transition{Action: adapter.Reap, Call: adapter.Call{Agent: "task"}})
	if rec.State() != adapter.Idle || !collected() {
		t.Fatalf("the turn that answered, its background over: %s, collected %v", rec.State(), collected())
	}

	set(adapter.Working, "", "p2")
	set(adapter.Idle, "", "p2")
	if collected() {
		t.Fatal("the person's turn after it is collected")
	}

	rec.Owe(asker, eventlog.OweFinal, 1, at)
	rec.Sent = at
	set(adapter.Working, "", "p3")
	set(adapter.Idle, adapter.KindError, "p3")
	if rec.Answered == nil || rec.Answered.Turn != "p3" || collected() {
		t.Fatalf("a failed turn answered %+v, collected %v", rec.Answered, collected())
	}

	rec.Owe(asker, eventlog.OweReply, 1, at)
	rec.Queued = at
	set(adapter.Working, "", "p4")
	set(adapter.Idle, "", "p4")
	if collected() {
		t.Fatal("a turn a reply ask started is collected")
	}
}

// A reply ask is answered by tmag reply, never by a turn that ends, and
// binds no turn: a reply may come from any, the person's too.
func TestAReplyAskIsNotAnsweredByATurn(t *testing.T) {
	rec := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Turn: "p0", Since: t0}
	rec.Owe(eventlog.Actor{Agent: proc.Codex, Session: "a1"}, eventlog.OweReply, 1, t0)
	rec.Queued = t0
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "p1"}, t0.Add(time.Second))
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle, Turn: "p1"}, t0.Add(time.Minute))
	if rec.Answered != nil || len(rec.Owes) != 1 || rec.Owes[0].Turn != "" {
		t.Fatalf("a turn answered a reply ask: %+v, owes %+v", rec.Answered, rec.Owes)
	}
}

func TestRecentEntryConfirmationsAreBounded(t *testing.T) {
	r := Record{Agent: proc.OMP, ID: "r", Main: adapter.Idle}
	for i := 0; i < 2*MaxOwes; i++ {
		r.Sent = t0.Add(time.Duration(i))
		r, _ = Apply(r, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: strconv.Itoa(i)}, r.Sent)
		r, _ = Apply(r, adapter.Transition{Action: adapter.Set, State: adapter.Idle}, r.Sent)
	}
	if len(r.Confirmed) != MaxOwes || r.Confirmed[0].Turn != strconv.Itoa(MaxOwes) {
		t.Fatalf("recent confirmations %v", r.Confirmed)
	}
}

func TestPiInterjectionSettlesOnlyThePriorFinalAsk(t *testing.T) {
	for _, agent := range []string{proc.Pi, proc.OMP} {
		asker := eventlog.Actor{Agent: proc.Claude, Session: "a"}
		rec := Record{Agent: agent, ID: "receiver", Main: adapter.Idle, Sent: t0}
		rec.Owe(asker, eventlog.OweFinal, 1, t0)
		reply := rec.Owe(asker, eventlog.OweReply, 1, t0)
		for _, id := range []string{"first", "second", "third"} {
			tr := adapter.Map(agent, adapter.Payload{HookEventName: "message_end", TurnID: id})
			rec, _ = Apply(rec, tr, t0.Add(time.Second))
		}
		rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle}, t0.Add(time.Minute))
		if len(rec.Confirmed) != 1 || !rec.Confirmed[0].Settled || rec.Confirmed[0].Turn != "first" || rec.Confirmed[0].Sent != t0 || rec.Turn != "third" || rec.Answered != nil || !slices.Equal(rec.Owes, []eventlog.Obligation{reply}) {
			t.Fatalf("%s assigned an answer to the wrong turn: %+v", agent, rec)
		}
	}
}

func TestFinalAskIsBoundOnlyByAPromptTmagSent(t *testing.T) {
	asker := eventlog.Actor{Agent: proc.Codex, Session: "a1"}
	rec := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Turn: "p0", Since: t0}
	rec.Owe(asker, eventlog.OweFinal, 1, t0)
	// The person typed first: no prompt of tmag's waits for a turn.
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "p1"}, t0.Add(time.Second))
	if len(rec.Owes) != 1 || rec.Owes[0].Turn != "" {
		t.Fatalf("a turn tmag did not prompt was bound: %+v", rec.Owes)
	}
	// The ask's prompt started no turn within the window: nothing is owed.
	rec, _ = Apply(rec, startOf("", "Bash", "c1"), t0.Add(PendingWindow))
	if rec.Owes != nil {
		t.Fatalf("an ask that started no turn is still owed: %+v", rec.Owes)
	}
}

func TestReplyAskOutlivesTurnsUntilSettled(t *testing.T) {
	asker := eventlog.Actor{Agent: proc.Codex, Session: "a1"}
	rec := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Turn: "p0", Since: t0}
	o := rec.Owe(asker, eventlog.OweReply, 2, t0)
	rec.Queued = t0
	for i, state := range []string{adapter.Working, adapter.Idle, adapter.Working, adapter.Idle} {
		rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: state, Turn: "p" + strconv.Itoa(1+i/2)}, t0.Add(time.Hour))
	}
	if len(rec.Owes) != 1 || rec.Owes[0] != o {
		t.Fatalf("turns changed a reply ask: %+v", rec.Owes)
	}
	if !rec.Settle(o.ID) || rec.Owes != nil || rec.Settle(o.ID) {
		t.Fatalf("settling: %+v", rec.Owes)
	}
}

func TestAFinalAskThatLapsedBindsNoLaterTurn(t *testing.T) {
	asker := eventlog.Actor{Agent: proc.Codex, Session: "a1"}
	rec := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Turn: "p0", Since: t0}
	rec.Owe(asker, eventlog.OweFinal, 1, t0)
	rec.Sent = t0
	if len(rec.Owing(t0.Add(PendingWindow-time.Second))) != 1 || rec.Owing(t0.Add(PendingWindow)) != nil {
		t.Fatalf("owing across the window: %+v", rec.Owes)
	}
	// The receiver was silent; the person's prompt starts the next turn.
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Working, Turn: "p1"}, t0.Add(time.Minute))
	if rec.Owes != nil {
		t.Fatalf("a lapsed ask was bound to a later turn: %+v", rec.Owes)
	}
}

func TestAClaimHoldsAReplyObligationWhileItsProcessRuns(t *testing.T) {
	var rec Record
	o := rec.Owe(eventlog.Actor{Agent: proc.Codex, Session: "a1"}, eventlog.OweReply, 1, t0)
	mine, theirs := Claim{ID: o.ID, PID: 10, Start: "s10"}, Claim{ID: o.ID, PID: 11, Start: "s11"}
	rec.Claim(mine)
	running := func(c Claim) bool { return c.PID == 10 }
	if !rec.Claimed(o.ID, running) || rec.Claimed(o.ID, func(Claim) bool { return false }) {
		t.Fatalf("claimed: %+v", rec.Replying)
	}
	// Another process takes over the claim of one that no longer runs; the
	// first one's release then leaves it alone.
	rec.Claim(theirs)
	before := rec.Reports()
	if rec.Unclaim(mine) || len(rec.Replying) != 1 || rec.Reports() != before {
		t.Fatalf("a stale release took %+v", rec.Replying)
	}
	if !rec.Unclaim(theirs) || rec.Replying != nil {
		t.Fatalf("unclaiming: %+v", rec.Replying)
	}
	rec.Claim(mine)
	if !rec.Settle(o.ID) || rec.Owes != nil || rec.Replying != nil {
		t.Fatalf("settling keeps %+v %+v", rec.Owes, rec.Replying)
	}
}

func TestOwesAreBounded(t *testing.T) {
	var rec Record
	for range 3 * MaxOwes {
		rec.Owe(eventlog.Actor{Agent: proc.Codex, Session: "a1"}, eventlog.OweReply, 1, t0)
	}
	rec, _ = Apply(rec, adapter.Transition{Action: adapter.Set, State: adapter.Idle}, t0)
	if len(rec.Owes) != MaxOwes {
		t.Fatalf("a record keeps %d obligations", len(rec.Owes))
	}
}

func TestEventsReportWhatASessionOwes(t *testing.T) {
	rec := Record{Agent: proc.Claude, ID: "s1", Main: adapter.Idle, Turn: "p0", Since: t0}
	before := rec.Reports()
	rec.Owe(eventlog.Actor{Agent: proc.Codex, Session: "a1"}, eventlog.OweFinal, 1, t0)
	if rec.Reports() == before {
		t.Fatal("opening an obligation changes nothing an event reports")
	}
	opened := rec.Reports()
	rec.Owes[0].Turn = "p1"
	if rec.Reports() == opened {
		t.Fatal("binding an obligation's turn changes nothing an event reports")
	}
	var ev eventlog.Event
	rec.Report(&ev)
	if len(ev.Owes) != 1 || ev.Owes[0] != rec.Owes[0] {
		t.Fatalf("event owes = %+v", ev.Owes)
	}
	bound := rec.Reports()
	rec.Answered = &eventlog.Answered{To: eventlog.Actor{Agent: proc.Codex, Session: "a1"}, Turn: "p1"}
	if rec.Reports() == bound {
		t.Fatal("answering an ask changes nothing an event reports")
	}
	rec.Report(&ev)
	if ev.Answered == nil || *ev.Answered != *rec.Answered || ev.Answered == rec.Answered {
		t.Fatalf("event answered = %+v", ev.Answered)
	}
}

// A declared agent's tools are its own: a permission request about one
// named as Claude Code's question or plan tool asks for permission, names
// its tool, and closes when a call of that tool ends.
func TestADeclaredAgentsPromptIsLiteral(t *testing.T) {
	cur := Record{Agent: "gemini", ID: "g1", Main: adapter.Working, Turn: "t1", Since: t0}
	for _, tool := range []string{"AskUserQuestion", "ExitPlanMode", "@mcp"} {
		rec, _ := Apply(cur, adapter.Map("gemini", adapter.Payload{HookEventName: "PermissionRequest", TurnID: "t1", ToolName: tool}), t0)
		is(t, rec, adapter.Blocked, adapter.KindPermission)
		if refs := rec.RequestRefs(); len(refs) != 1 || refs[0].Kind != adapter.KindPermission || refs[0].Tool != tool {
			t.Fatalf("%s: requests %+v", tool, refs)
		}
		rec, _ = Apply(rec, adapter.Map("gemini", adapter.Payload{HookEventName: "PostToolUse", TurnID: "t1", ToolName: tool, ToolUseID: "c1"}), t0)
		is(t, rec, adapter.Working, "")
	}
}
