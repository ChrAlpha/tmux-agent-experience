package e2e

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/answer"
	"github.com/ChrAlpha/tmux-agent-experience/internal/attach"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/query"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

// Claude Code reports no hook when a turn is interrupted, but its status file
// turns idle. A read path applies tmag's idle transition from that file and
// logs it, so the session is listed idle without a Stop.
func TestClaudeStatusFileEndsAnUnreportedTurn(t *testing.T) {
	h := start(t)
	f := h.follow()
	out := filepath.Join(h.dir, "received")
	config := filepath.Join(h.dir, "claude-config")
	pane := h.spawn(h.dir, map[string]string{
		"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_KEYS": "1",
		"FAKE_STATUS": "1", "CLAUDE_CONFIG_DIR": config, "FAKE_TURN_MS": "60000",
	}, filepath.Join(bin, "claude"))
	h.waitPane(pane, "idle", "process")

	if r := h.tmag("", "send", sidA[:8], "long work"); r.code != 0 {
		t.Fatalf("send: %d %s", r.code, r.out)
	}
	h.waitSession(sidA, "working")

	// The person interrupts, as Claude Code's Escape does: no hook fires.
	h.tmux("send-keys", "-t", pane, "Escape")
	h.eventually("the status file to idle the session", func() bool {
		s, ok := h.sessionOf(sidA)
		if !ok || s.State != "idle" || h.loggedState(sidA) != "idle" {
			return false
		}
		for _, e := range h.events(sidA) {
			if e.Event == "Idle" && e.State == "idle" {
				return true
			}
		}
		return false
	})
	if got := h.eventNames(sidA); strings.Contains(got, "Stop:") {
		t.Fatalf("a hook reported an interrupt: %s", got)
	}
	f.agrees(h)
}

// Claude Code tells no hook of a permission dialog the person answers in it,
// but its status file shows the dialog closed. After Yes the call runs on,
// and the answer hook closes its request itself and leaves; after No the
// agent ends the hook and the turn, and the first read ends them in tmag
// too. Either way the session leaves blocked within a second of the status
// showing it, and tmag answer is refused instead of reported delivered. Of
// dialogs up at once the status shows none closed until the last is
// answered, so their requests stay open until then, and each hook closes its
// own. A decision given while the dialog is up is delivered, and a hook
// whose agent dies leaves on its own. tmag runs in a time zone of its own:
// off Linux it reads ps's lstart there, and Claude Code writes its own start
// in UTC.
func TestClaudeDialogAnsweredInTheAgent(t *testing.T) {
	t.Setenv("TZ", "TST-8")
	h := start(t)
	out := filepath.Join(h.dir, "received")
	pane := h.spawn(h.dir, map[string]string{
		"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_ANSWER": "1",
		"FAKE_STATUS": "1", "CLAUDE_CONFIG_DIR": filepath.Join(h.dir, "claude-config"), "FAKE_TURN_MS": "60000",
	}, filepath.Join(bin, "claude"))
	h.waitPane(pane, "idle", "process")
	store := session.Store{Dir: h.state}
	rec, ok, err := store.Get(context.Background(), "claude", sidA)
	if err != nil || !ok || rec.StatusFile == "" {
		t.Fatalf("session = %+v, %v", rec, err)
	}
	// statusIs waits until the agent's status file says want, and returns
	// when it saw it.
	statusIs := func(want string) time.Time {
		t.Helper()
		for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
			b, _ := os.ReadFile(rec.StatusFile)
			var status struct{ Status string }
			if json.Unmarshal(b, &status) == nil && status.Status == want {
				return time.Now()
			}
		}
		t.Fatalf("the status file never said %s", want)
		return time.Time{}
	}
	// open types line and returns the n requests it opens, once a hook waits
	// on each and the status waits on the person.
	open := func(line string, n int) []eventlog.Request {
		t.Helper()
		reqs := h.opens(pane, line, n)
		statusIs("waiting")
		return reqs
	}
	// closed reads the record itself, closing nothing as tmag's reads would,
	// until it holds no request, which it must within a second of since, and
	// returns it.
	closed := func(since time.Time) session.Record {
		t.Helper()
		for {
			cur, ok, err := store.Get(context.Background(), "claude", sidA)
			if err != nil || !ok {
				t.Fatalf("session = %+v, %v", cur, err)
			}
			if len(cur.Requests) == 0 {
				return cur
			}
			if time.Since(since) > time.Second {
				t.Fatalf("a request is still open %s after the status showed its dialog closed", time.Since(since))
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	refused := func(req eventlog.Request) {
		t.Helper()
		r := h.tmag("", "answer", sidA[:8], req.ID, "allow")
		if r.code != 3 || !strings.Contains(r.out, "refused (changed)") || !strings.Contains(r.out, "\nnext: run tmag list and decide again\n") {
			t.Fatalf("answer after the dialog closed in the agent: %d %s", r.code, r.out)
		}
	}

	// While the dialog is up its hook waits on, looking at the status, and a
	// decision through tmag is delivered.
	req := open("block", 1)[0]
	time.Sleep(time.Second)
	if !answer.Waiting(h.state, req.ID) {
		t.Fatal("the hook left while its dialog was up")
	}
	if r := h.tmag("", "answer", sidA[:8], req.ID, "allow"); r.code != 0 {
		t.Fatalf("answer: %d %s", r.code, r.out)
	}
	h.received(out, "hook:allow")
	h.waitSession(sidA, "idle")

	// Yes in the agent: the call runs on, and the hook closes the request
	// and leaves. No read runs meanwhile, a follower's included, so the hook
	// is what closes it.
	req = open("block", 1)[0]
	h.tmux("send-keys", "-t", pane, "yes", "Enter")
	if cur := closed(statusIs("busy")); cur.State() != "working" {
		t.Fatalf("after Yes the session is %s", cur.State())
	}
	h.eventually("the hook to leave", func() bool { return answer.Probe(context.Background(), h.state, req.ID) == answer.Dead })
	refused(req)
	if got := h.eventNames(sidA); !strings.HasSuffix(got, "PermissionRequest:blocked Working:working") {
		t.Fatalf("events = %s", got)
	}
	h.tmux("send-keys", "-t", pane, "/end", "Enter")
	h.waitSession(sidA, "idle")

	// Two dialogs at once, as parallel calls ask: Yes on the first shows the
	// second while the status still waits on the person, so whatever reads,
	// both requests stay open and both hooks wait. Yes on the second turns it
	// busy, and each hook closes its own request; still no read runs.
	reqs := open("block2", 2)
	h.tmux("send-keys", "-t", pane, "yes", "Enter")
	h.received(out, "terminal:yes")
	time.Sleep(time.Second)
	if s, _ := h.sessionOf(sidA); s.State != "blocked" || len(s.Requests) != 2 || slices.ContainsFunc(reqs, func(q eventlog.Request) bool { return !answer.Waiting(h.state, q.ID) }) {
		t.Fatalf("after Yes on the first of two dialogs: %+v", s)
	}
	h.tmux("send-keys", "-t", pane, "yes", "Enter")
	if cur := closed(statusIs("busy")); cur.State() != "working" {
		t.Fatalf("after Yes on both dialogs the session is %s", cur.State())
	}
	for _, q := range reqs {
		h.eventually("the hook to leave", func() bool { return answer.Probe(context.Background(), h.state, q.ID) == answer.Dead })
		refused(q)
	}
	if got := h.eventNames(sidA); !strings.HasSuffix(got, "PermissionRequest:blocked PermissionRequest:blocked Working:blocked Working:working") {
		t.Fatalf("events = %s", got)
	}
	h.tmux("send-keys", "-t", pane, "/end", "Enter")
	h.waitSession(sidA, "idle")
	f := h.follow()

	// No in the agent: the agent ends the hook and the turn, telling no hook,
	// and the first read after its status shows it ends the turn.
	req = open("block", 1)[0]
	h.tmux("send-keys", "-t", pane, "no", "Enter")
	statusIs("idle")
	if s, ok := h.sessionOf(sidA); !ok || s.State != "idle" || len(s.Requests) != 0 {
		t.Fatalf("after No, the first read shows %+v", s)
	}
	h.eventually("the hook to leave", func() bool { return answer.Probe(context.Background(), h.state, req.ID) == answer.Dead })
	refused(req)
	if got := h.eventNames(sidA); !strings.HasSuffix(got, "PermissionRequest:blocked Idle:idle") {
		t.Fatalf("events = %s", got)
	}
	f.agrees(h)

	// The agent dies with its dialog up, and nothing reads meanwhile: its
	// hook, which outlives it as Claude Code's do, leaves on its own, before
	// any read ends the session.
	f.stop()
	req = open("block", 1)[0]
	agent := h.tmux("display-message", "-p", "-t", pane, "#{pane_pid}")
	if err := exec.Command("kill", "-KILL", agent).Run(); err != nil {
		t.Fatal(err)
	}
	h.eventually("the hook of a dead agent to leave", func() bool {
		return answer.Probe(context.Background(), h.state, req.ID) == answer.Dead
	})
	if cur, ok, err := store.Get(context.Background(), "claude", sidA); err != nil || !ok || len(cur.Requests) != 1 {
		t.Fatalf("the session once its hook left = %+v, %v, %v; want it as the agent left it", cur, ok, err)
	}
	if _, ok := h.sessionOf(sidA); ok {
		t.Fatal("the first read still lists the session of a dead agent")
	}
}

// Compaction qualifies a working turn as compacting and ends where it began;
// a failed turn keeps the agent's reason, in the view and in its event.
func TestCompactionAndFailureReachTheView(t *testing.T) {
	h := start(t)
	h.externalHook(map[string]any{"hook_event_name": "UserPromptSubmit", "session_id": sidA, "prompt_id": "p1", "cwd": h.dir})
	h.waitSession(sidA, "working")
	h.externalHook(map[string]any{"hook_event_name": "PreCompact", "session_id": sidA, "prompt_id": "p1", "trigger": "auto"})
	h.eventually("the automatic compaction to qualify the turn", func() bool {
		s, ok := h.sessionOf(sidA)
		return ok && s.State == "working" && s.Kind == "compacting"
	})
	h.externalHook(map[string]any{"hook_event_name": "PostCompact", "session_id": sidA, "prompt_id": "p1", "trigger": "auto"})
	h.eventually("the turn to go on after compaction", func() bool {
		s, ok := h.sessionOf(sidA)
		return ok && s.State == "working" && s.Kind == ""
	})
	h.externalHook(map[string]any{"hook_event_name": "Stop", "session_id": sidA, "prompt_id": "p1"})
	h.waitSession(sidA, "idle")

	// A manual compaction of an idle session works for it, then leaves it idle.
	h.externalHook(map[string]any{"hook_event_name": "PreCompact", "session_id": sidA, "prompt_id": "p2", "trigger": "manual"})
	h.eventually("the manual compaction to start work", func() bool {
		s, ok := h.sessionOf(sidA)
		return ok && s.State == "working" && s.Kind == "compacting"
	})
	h.externalHook(map[string]any{"hook_event_name": "PostCompact", "session_id": sidA, "prompt_id": "p2", "trigger": "manual"})
	h.waitSession(sidA, "idle")

	h.externalHook(map[string]any{"hook_event_name": "StopFailure", "session_id": sidA, "prompt_id": "p3", "error": "model_not_found"})
	h.eventually("the failure reason in the view", func() bool {
		s, ok := h.sessionOf(sidA)
		return ok && s.State == "idle" && s.Kind == "error" && s.Reason == "model_not_found"
	})
	events := h.events(sidA)
	last := events[len(events)-1]
	if last.Event != "StopFailure" || last.Kind != "error" || last.Reason != "model_not_found" {
		t.Fatalf("failure event = %+v", last)
	}
}

// A native Idle reached through a read path also projects the listed pane,
// before a later no-op idle_prompt hook returns.
func TestNativeIdleProjectsTheListedPane(t *testing.T) {
	h := start(t)
	out := filepath.Join(h.dir, "received")
	pane := h.spawn(h.dir, map[string]string{
		"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_KEYS": "1",
		"FAKE_STATUS": "1", "CLAUDE_CONFIG_DIR": filepath.Join(h.dir, "claude-config"), "FAKE_TURN_MS": "60000",
	}, filepath.Join(bin, "claude"))
	h.waitPane(pane, "idle", "process")
	h.tmux("send-keys", "-t", pane, "long work", "Enter")
	h.eventually("working projection", func() bool {
		return h.tmux("display-message", "-p", "-t", pane, "#{@tmag_state}") == "working"
	})
	store := session.Store{Dir: h.state}
	before, ok, err := store.Get(context.Background(), "claude", sidA)
	if err != nil || !ok || !listsPane(before, pane) {
		t.Fatalf("the pane is not listed: %+v %v", before, err)
	}
	h.tmux("send-keys", "-t", pane, "Escape")
	h.waitSession(sidA, "idle") // list applies and projects the native Idle transition.
	after, ok, err := store.Get(context.Background(), "claude", sidA)
	if err != nil || !ok || !listsPane(after, pane) {
		t.Fatalf("the pane was unlisted: %+v %v", after, err)
	}
	if got := h.tmux("display-message", "-p", "-t", pane, "#{@tmag_state}"); got != "idle" {
		t.Fatalf("after list: record=%s pane=%s", after.State(), got)
	}
	// A later native idle_prompt is a no-op on the now-idle record; the pane
	// must stay idle after the synchronous notification hook returns.
	h.tmux("send-keys", "-t", pane, "/notify", "Enter")
	readEventually(t, out, "/notify")
	h.tmux("send-keys", "-t", pane, "/barrier", "Enter")
	readEventually(t, out, "/barrier")
	if got := h.tmux("display-message", "-p", "-t", pane, "#{@tmag_state}"); got != "idle" {
		t.Fatalf("native Idle and subsequent idle_prompt left the listed pane %s; want idle", got)
	}
}

// A native Idle learned while an interrupt waits for its locks is applied and
// logged before the locked gate, so the interrupt refuses instead of pressing
// Escape on an idle agent.
func TestInterruptRechecksNativeIdle(t *testing.T) {
	h := start(t)
	out := filepath.Join(h.dir, "received")
	pane := h.spawn(h.dir, map[string]string{
		"FAKE_SESSION": sidA, "FAKE_OUT": out, "FAKE_HOOKS": "1", "FAKE_KEYS": "1",
		"FAKE_STATUS": "1", "CLAUDE_CONFIG_DIR": filepath.Join(h.dir, "claude-config"), "FAKE_TURN_MS": "60000",
	}, filepath.Join(bin, "claude"))
	h.waitPane(pane, "idle", "process")
	if r := h.tmag("", "send", sidA[:8], "long work"); r.code != 0 {
		t.Fatal(r)
	}
	s := h.waitSession(sidA, "working")
	store := session.Store{Dir: h.state}
	rec, ok, err := store.Get(context.Background(), "claude", sidA)
	if err != nil || !ok {
		t.Fatal(err)
	}
	query.BeforePaneLock = func() {
		err := attach.Lock(context.Background(), h.state, s.Panes[0].Server, pane, func() error {
			h.tmux("send-keys", "-t", pane, "Escape")
			h.eventually("native idle before the locked gate", func() bool {
				b, _ := os.ReadFile(rec.StatusFile)
				var status struct {
					Status  string `json:"status"`
					Updated int64  `json:"statusUpdatedAt"`
				}
				_ = json.Unmarshal(b, &status)
				return status.Status == "idle" && status.Updated > rec.LastHookAt.UnixMilli()
			})
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	defer func() { query.BeforePaneLock = nil }()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if d, err := query.Interrupt(ctx, eventlog.Open(h.state), sidA[:8]); err == nil {
		t.Fatalf("interrupt delivered Escape despite proven native idle before locked recheck: via=%s seq=%d", d.Via, d.Seq)
	}

	rec, ok, err = store.Get(ctx, "claude", sidA)
	if err != nil || !ok || rec.State() != "idle" {
		t.Fatalf("record not idle after the locked refusal: %+v %v", rec, err)
	}
	if got := h.tmux("display-message", "-p", "-t", pane, "#{@tmag_state}"); got != "idle" {
		t.Fatalf("the locked native Idle refusal left the listed pane %s; want idle", got)
	}
	// A later idle_prompt and read must leave the pane idle, not project the
	// old working state back.
	h.tmux("send-keys", "-t", pane, "/notify", "Enter")
	readEventually(t, out, "/notify")
	h.tmux("send-keys", "-t", pane, "/barrier", "Enter")
	readEventually(t, out, "/barrier")
	h.waitSession(sidA, "idle")
	if got := h.tmux("display-message", "-p", "-t", pane, "#{@tmag_state}"); got != "idle" {
		t.Fatalf("locked native Idle refusal plus idle_prompt and list left the listed pane %s; want idle", got)
	}
}

// A Codex manual compaction arrives as Stop, then PreCompact and PostCompact
// with no prompt around it: it works for the compaction and returns idle. Its
// compaction payloads carry no permission_mode, which leaves the class last
// reported as it was.
func TestCodexCompactionReachesTheView(t *testing.T) {
	h := start(t)
	hook := func(payload map[string]any) {
		t.Helper()
		b, _ := json.Marshal(payload)
		if r := h.tmag(string(b), "hook", "codex"); r.code != 0 || r.out != "" {
			t.Fatalf("hook: %d %s", r.code, r.out)
		}
	}
	base := func(event string, more map[string]any) map[string]any {
		p := map[string]any{"hook_event_name": event, "session_id": sidC, "cwd": h.dir}
		for k, v := range more {
			p[k] = v
		}
		return p
	}
	hook(base("SessionStart", map[string]any{"source": "startup", "permission_mode": "bypassPermissions"}))
	hook(base("UserPromptSubmit", map[string]any{"turn_id": "t1"}))
	hook(base("Stop", map[string]any{"turn_id": "t1"}))
	h.waitSession(sidC, "idle")

	hook(base("PreCompact", map[string]any{"trigger": "manual", "turn_id": "t2"}))
	h.eventually("the manual compaction to work", func() bool {
		s, ok := h.sessionOf(sidC)
		return ok && s.State == "working" && s.Kind == "compacting"
	})
	rec, ok, err := (session.Store{Dir: h.state}).Get(context.Background(), "codex", sidC)
	if err != nil || !ok || rec.Permission != adapter.PermissionBypass {
		t.Fatalf("the class without a permission_mode = %+v, %v", rec, err)
	}
	hook(base("PostCompact", map[string]any{"trigger": "manual", "turn_id": "t2"}))
	h.waitSession(sidC, "idle")
	if got := h.eventNames(sidC); !strings.Contains(got, "PreCompact:working") || !strings.Contains(got, "PostCompact:idle") {
		t.Fatalf("events = %s", got)
	}
}
