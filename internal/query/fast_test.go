package query

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/adapter"
	"github.com/ChrAlpha/tmux-agent-experience/internal/attach"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// readSock is the server of every pane of a readWorld.
const readSock = "/tmp/tmux-1/default"

// readWorld is the world reads read: every pane, as tmux lists them, and
// every process. Load reads all of it; a read of one session reads the pane
// its record lists and a process's lineage, as Linux reads one, which shows
// no process beside it.
type readWorld struct {
	panes []tmux.Pane
	procs []proc.Process
	// loads counts the reads of the whole world, paneReads the panes read
	// one by one.
	loads, paneReads int
}

func (w *readWorld) world() *attach.World {
	return &attach.World{Panes: w.panes, Proc: proc.NewTable(w.procs)}
}

// use stores recs and has reads read w until the test ends; it returns the
// store.
func (w *readWorld) use(t *testing.T, recs ...session.Record) session.Store {
	t.Helper()
	store := session.Store{Dir: t.TempDir()}
	for _, r := range recs {
		if err := store.Put(context.Background(), r); err != nil {
			t.Fatal(err)
		}
	}
	saved := reads
	t.Cleanup(func() { reads = saved })
	reads.load = func(ctx context.Context, store session.Store) (View, *attach.World, error) {
		w.loads++
		return w.view(t, store), w.world(), nil
	}
	reads.pane = func(_ context.Context, server, id string) (tmux.Pane, error) {
		w.paneReads++
		if p, ok := w.world().Find(server, id); ok {
			return p, nil
		}
		return tmux.Pane{}, fmt.Errorf("can't find pane: %s", id)
	}
	reads.lineage = func(_ context.Context, pid int) (*proc.Table, error) {
		all := proc.NewTable(w.procs)
		var ps []proc.Process
		for _, a := range all.Ancestors(pid) {
			if p, ok := all.Get(a); ok {
				ps = append(ps, p)
			}
		}
		if len(ps) == 0 {
			return nil, os.ErrInvalid
		}
		return proc.NewTable(ps), nil
	}
	return store
}

// view is Load's view of w and the sessions store holds.
func (w *readWorld) view(t *testing.T, store session.Store) View {
	t.Helper()
	recs, _, err := store.All(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return Build(w.world(), recs)
}

func startOf(pid int) string { return strconv.Itoa(1000 + pid) }

// agentIn adds pane id, whose shell, process shell, runs agent as process
// client, which holds the terminal, and the session id the client's hooks
// attached to the pane; it returns the session's record.
func (w *readWorld) agentIn(pane string, shell, client int, agent, id string) session.Record {
	w.procs = append(w.procs,
		proc.Process{PID: shell, PPID: 1, PGID: shell, TPGID: client, Start: startOf(shell), Comm: "zsh", Args: "-zsh", Argv: []string{"-zsh"}},
		proc.Process{PID: client, PPID: shell, PGID: client, TPGID: client, Start: startOf(client), Comm: agent, Args: agent, Argv: []string{agent}})
	rec := session.Record{
		Agent: agent, ID: id, Main: adapter.Idle, Cwd: "/work/" + id,
		Host:  session.Host{PID: client, Start: startOf(client), Role: proc.Terminal},
		Shown: []session.Shown{{Server: readSock, Pane: pane, PID: client, Start: startOf(client)}},
	}
	w.panes = append(w.panes, tmux.Pane{
		Server: readSock, ID: pane, PID: shell, Command: agent, Path: rec.Cwd,
		Session: "work", Window: len(w.panes), WindowName: id, Title: "✳ " + id,
		Options: attachedTo(agent, id, client),
	})
	return rec
}

// attachedTo is the attachment a hook of client pid makes to session id.
func attachedTo(agent, id string, pid int) map[string]string {
	return map[string]string{"agent": agent, "session": id, "pid": strconv.Itoa(pid), "start": startOf(pid), "evidence": attach.Process}
}

func (w *readWorld) process(pid int) *proc.Process {
	for i := range w.procs {
		if w.procs[i].PID == pid {
			return &w.procs[i]
		}
	}
	panic(fmt.Sprintf("no process %d", pid))
}

// sameRead checks that target resolves in got as in Load's view want, to
// the same session, pane, tool calls and error.
func sameRead(t *testing.T, got, want View, target string) Target {
	t.Helper()
	ctx := context.Background()
	gt, gerr := Resolve(ctx, got, target)
	wt, werr := Resolve(ctx, want, target)
	if fmt.Sprint(gerr) != fmt.Sprint(werr) || !reflect.DeepEqual(gt, wt) {
		t.Fatalf("%s resolves to %+v %v, Load's view to %+v %v", target, gt, gerr, wt, werr)
	}
	if wt.Session != nil {
		if g, w := got.Calls(*gt.Session), want.Calls(*wt.Session); !reflect.DeepEqual(g, w) {
			t.Fatalf("calls %+v, Load's view %+v", g, w)
		}
	}
	return wt
}

const (
	claudeID = "c0ffee01-aaaa"
	codexID  = "01a1a0b8-ed6f-7b52-b68a-fe4c0891964d"
)

// A read of one session reads its record, the pane the record lists and
// its host's lineage alone when they prove all Load would show of it, and
// what it reads is what Load's view would show: the same session, pane,
// calls and error. Anything they cannot prove is read from the whole world.
func TestLoadTargetIsLoadForOneSession(t *testing.T) {
	scratchTmux(t)
	for _, c := range []struct {
		name   string
		target string
		fast   bool
		// shown is how many panes show the session target resolves to in
		// Load's view, -1 when it resolves to none.
		shown int
		world func(w *readWorld) []session.Record
	}{
		{"a session shown in one pane", claudeID, true, 1, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			rec.Main, rec.Turn = adapter.Working, "t1"
			rec.Calls = []adapter.Call{{Tool: "Bash", ID: "call-1", Since: time.Unix(1700000000, 0).UTC()}}
			return []session.Record{rec}
		}},
		{"a unique prefix of its id", "c0ffee01", true, 1, func(w *readWorld) []session.Record {
			return []session.Record{w.agentIn("%1", 100, 101, proc.Claude, claudeID), w.agentIn("%2", 200, 201, proc.Claude, "c0ffee02-bbbb")}
		}},
		{"an id another begins with", "c0ffee01", true, 1, func(w *readWorld) []session.Record {
			return []session.Record{w.agentIn("%1", 100, 101, proc.Claude, "c0ffee01"), w.agentIn("%2", 200, 201, proc.Claude, "c0ffee01-bbbb")}
		}},
		{"a declared agent's session", "acme-1", true, 1, func(w *readWorld) []session.Record {
			return []session.Record{w.agentIn("%1", 100, 101, "acme", "acme-1")}
		}},
		{"a service's session, which no pane shows", "pi-service-1", true, 0, func(w *readWorld) []session.Record {
			w.procs = append(w.procs, proc.Process{PID: 300, PPID: 1, Start: startOf(300), Comm: "pi-rpc", Args: "pi-rpc", Argv: []string{"pi-rpc"}})
			return []session.Record{{Agent: proc.Pi, ID: "pi-service-1", Main: adapter.Idle, Host: session.Host{PID: 300, Start: startOf(300), Role: proc.Service}}}
		}},
		{"a Codex session, which a title shows", codexID, false, 1, func(w *readWorld) []session.Record {
			w.procs = append(w.procs, proc.Process{PID: 400, PPID: 1, Start: startOf(400), Comm: "codex", Args: "codex app-server", Argv: []string{"codex", "app-server"}})
			w.agentIn("%1", 100, 101, proc.Codex, "other")
			w.panes[0].Options, w.panes[0].Title = map[string]string{}, "proj | "+codexID[:29]+"..."
			return []session.Record{{Agent: proc.Codex, ID: codexID, Main: adapter.Idle, Cwd: "/work", Host: session.Host{PID: 400, Start: startOf(400), Role: proc.Service}}}
		}},
		{"a prefix too short", "c0f", false, -1, func(w *readWorld) []session.Record {
			return []session.Record{w.agentIn("%1", 100, 101, proc.Claude, claudeID)}
		}},
		{"an ambiguous prefix", "c0ffee", false, -1, func(w *readWorld) []session.Record {
			return []session.Record{w.agentIn("%1", 100, 101, proc.Claude, claudeID), w.agentIn("%2", 200, 201, proc.Claude, "c0ffee02-bbbb")}
		}},
		{"a prefix of one live and one ended session", "c0ffee", false, 1, func(w *readWorld) []session.Record {
			ended := session.Record{Agent: proc.Claude, ID: "c0ffee02-bbbb", Main: adapter.Idle, Host: session.Host{PID: 201, Start: startOf(201), Role: proc.Terminal}}
			return []session.Record{w.agentIn("%1", 100, 101, proc.Claude, claudeID), ended}
		}},
		{"a session whose host exited", claudeID, false, -1, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			w.procs = w.procs[:1]
			return []session.Record{rec}
		}},
		{"a pane", readSock + ":%1", false, 1, func(w *readWorld) []session.Record {
			return []session.Record{w.agentIn("%1", 100, 101, proc.Claude, claudeID)}
		}},
		{"a window's name", "work", false, -1, func(w *readWorld) []session.Record {
			return []session.Record{w.agentIn("%1", 100, 101, proc.Claude, claudeID)}
		}},
		{"a terminal's session no pane lists", claudeID, false, 0, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			rec.Shown, w.panes[0].Options = nil, map[string]string{}
			return []session.Record{rec}
		}},
		{"a session two panes show", claudeID, false, 2, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			again := w.agentIn("%2", 200, 201, proc.Claude, claudeID)
			rec.Shown = append(rec.Shown, again.Shown...)
			return []session.Record{rec}
		}},
		{"a pane that closed", claudeID, false, 0, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			w.panes = nil
			return []session.Record{rec}
		}},
		{"a pane whose program ended", claudeID, false, 0, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			w.panes[0].Dead = true
			return []session.Record{rec}
		}},
		{"a pane attached to another client since", claudeID, false, 0, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			w.panes[0].Options = attachedTo(proc.Claude, claudeID, 102)
			return []session.Record{rec}
		}},
		{"a host that is not the listed client", claudeID, false, 1, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			w.procs = append(w.procs, proc.Process{PID: 500, PPID: 1, Start: startOf(500), Comm: "claude", Args: "claude daemon", Argv: []string{"claude", "daemon"}})
			rec.Host = session.Host{PID: 500, Start: startOf(500), Role: proc.Service}
			return []session.Record{rec}
		}},
		{"an agent nested in another's pane", "pi-nested-1", false, 0, func(w *readWorld) []session.Record {
			// Claude Code's Bash tool runs pi: the pane's client is Claude
			// Code, whatever the pane's options say of pi.
			w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			w.procs = append(w.procs, proc.Process{PID: 102, PPID: 101, PGID: 101, TPGID: 101, Start: startOf(102), Comm: "pi", Args: "pi", Argv: []string{"pi"}})
			w.panes[0].Options = attachedTo(proc.Pi, "pi-nested-1", 102)
			return []session.Record{{
				Agent: proc.Pi, ID: "pi-nested-1", Main: adapter.Idle,
				Host:  session.Host{PID: 102, Start: startOf(102), Role: proc.Terminal},
				Shown: []session.Shown{{Server: readSock, Pane: "%1", PID: 102, Start: startOf(102)}},
			}}
		}},
		{"a suspended client beside an agent its shell started since", claudeID, false, 0, func(w *readWorld) []session.Record {
			// A script ran the attached client, which was suspended; the
			// shell then ran another agent, nearer the pane, which shows
			// nothing yet. Load finds that one the pane's client; the
			// attached client's lineage does not show it.
			rec := w.agentIn("%1", 100, 102, proc.Claude, claudeID)
			w.process(102).PPID, w.process(102).TPGID, w.process(100).TPGID = 101, 103, 103
			w.procs = append(w.procs,
				proc.Process{PID: 101, PPID: 100, PGID: 102, TPGID: 103, Start: startOf(101), Comm: "sh", Args: "sh run-claude", Argv: []string{"sh", "run-claude"}},
				proc.Process{PID: 103, PPID: 100, PGID: 103, TPGID: 103, Start: startOf(103), Comm: "claude", Args: "claude", Argv: []string{"claude"}})
			return []session.Record{rec}
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			w := &readWorld{}
			store := w.use(t, c.world(w)...)
			v, err := LoadTarget(context.Background(), store, c.target)
			if err != nil {
				t.Fatal(err)
			}
			if fast := w.loads == 0; fast != c.fast {
				t.Errorf("read alone: %v, want %v", fast, c.fast)
			}
			want := sameRead(t, v, w.view(t, store), c.target)
			shown := -1
			if want.Session != nil {
				shown = len(want.Session.Panes)
			}
			if shown != c.shown {
				t.Errorf("Load's view resolves %s to %+v, which %d panes show, want %d", c.target, want.Session, shown, c.shown)
			}
		})
	}
}

// A read of a session's directory reads none of its panes when its record
// names the directory, a Codex session's too, and lists and patches the
// same changes as over Load's view.
func TestLoadDirIsLoadForOneDirectory(t *testing.T) {
	scratchTmux(t)
	dir := repo(t)
	writeIn(t, dir, "a.txt", "a\n")
	git(t, dir, "add", "a.txt")
	git(t, dir, "commit", "-qm", "a")
	writeIn(t, dir, "a.txt", "a\nb\n")
	for _, c := range []struct {
		name   string
		target string
		fast   bool
		panes  int
		world  func(w *readWorld) []session.Record
	}{
		{"a session that names its directory", claudeID, true, 0, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			rec.Cwd = dir
			return []session.Record{rec}
		}},
		{"a Codex session that names its directory", codexID, true, 0, func(w *readWorld) []session.Record {
			w.procs = append(w.procs, proc.Process{PID: 400, PPID: 1, Start: startOf(400), Comm: "codex", Args: "codex app-server", Argv: []string{"codex", "app-server"}})
			return []session.Record{{Agent: proc.Codex, ID: codexID, Main: adapter.Idle, Cwd: dir, Host: session.Host{PID: 400, Start: startOf(400), Role: proc.Service}}}
		}},
		{"a session whose pane names its directory", claudeID, true, 1, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
			rec.Cwd, w.panes[0].Path = "", dir
			return []session.Record{rec}
		}},
		{"a Codex session whose pane names its directory", codexID, false, 0, func(w *readWorld) []session.Record {
			rec := w.agentIn("%1", 100, 101, proc.Codex, codexID)
			rec.Cwd, w.panes[0].Path = "", dir
			return []session.Record{rec}
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			w := &readWorld{}
			store := w.use(t, c.world(w)...)
			ctx := context.Background()
			v, err := LoadDir(ctx, store, c.target)
			if err != nil {
				t.Fatal(err)
			}
			if fast := w.loads == 0; fast != c.fast || w.paneReads != c.panes {
				t.Errorf("read alone: %v, reading %d panes; want %v, %d", fast, w.paneReads, c.fast, c.panes)
			}
			want := w.view(t, store)
			got, err := ListChanges(ctx, v, c.target, nil)
			if wanted, werr := ListChanges(ctx, want, c.target, nil); err != nil || werr != nil || !reflect.DeepEqual(got, wanted) || len(got.Files) != 1 {
				t.Errorf("changes %+v %v, over Load's view %+v %v", got, err, wanted, werr)
			}
			patch, _, err := Diff(ctx, v, c.target, "a.txt", nil)
			if wanted, _, werr := Diff(ctx, want, c.target, "a.txt", nil); err != nil || werr != nil || patch != wanted {
				t.Errorf("patch %q %v, over Load's view %q %v", patch, err, wanted, werr)
			}
		})
	}
}

// read --last, --turns and --turn read a session shown in one pane from its
// record, its pane and its host's lineage alone, and give the session as
// Load's view has it.
func TestTurnsReadOneSessionAlone(t *testing.T) {
	scratchTmux(t)
	path := filepath.Join(t.TempDir(), "s.jsonl")
	transcript := `{"type":"user","promptId":"t1","origin":{"kind":"human"},"message":{"role":"user","content":"hi"}}` + "\n" +
		`{"type":"assistant","message":{"model":"claude-opus-5-5","stop_reason":"end_turn","id":"m1","role":"assistant","content":[{"type":"text","text":"hello"}]}}` + "\n"
	if err := os.WriteFile(path, []byte(transcript), 0o600); err != nil {
		t.Fatal(err)
	}
	w := &readWorld{}
	rec := w.agentIn("%1", 100, 101, proc.Claude, claudeID)
	rec.Turn, rec.Transcript = "t1", path
	store := w.use(t, rec)
	ctx := context.Background()
	want, ok := w.view(t, store).Session(proc.Claude, claudeID)
	if !ok || len(want.Panes) != 1 {
		t.Fatalf("Load's view shows %+v", want)
	}
	same := func(verb string, s Session, err error) {
		t.Helper()
		if err != nil || !reflect.DeepEqual(s, want) {
			t.Errorf("%s: %+v %v, Load's view %+v", verb, s, err, want)
		}
	}
	s, last, err := LastReply(ctx, store, claudeID)
	same("--last", s, err)
	if last.ID != "t1" || last.Reply != "hello" {
		t.Errorf("--last: %+v", last)
	}
	s, turns, earlier, err := Turns(ctx, store, claudeID, 2, "")
	same("--turns", s, err)
	if len(turns) != 1 || turns[0].ID != "t1" || earlier == nil || *earlier {
		t.Errorf("--turns: %+v, earlier %v", turns, earlier)
	}
	s, turn, err := Turn(ctx, store, claudeID, "t1")
	same("--turn", s, err)
	if turn.ID != "t1" || turn.Reply != "hello" {
		t.Errorf("--turn: %+v", turn)
	}
	if w.loads != 0 {
		t.Errorf("read the whole world %d times", w.loads)
	}
}
