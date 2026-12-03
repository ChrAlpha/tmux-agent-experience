// Package query implements the read and control operations of the tmag
// contract over sessions, the panes that show them, and the event log.
package query

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/ChrAlpha/tmux-agent-experience/internal/attach"
	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// Shown is a pane that shows a session, from the session's side.
type Shown struct {
	Server   string `json:"server"`
	ID       string `json:"id"`
	Evidence string `json:"evidence"`
	View     string `json:"view"`
}

// Session is one agent session, wherever it runs.
type Session struct {
	LastHookAt time.Time `json:"last_hook_at,omitzero"`
	ID         string    `json:"id"`
	Agent      string    `json:"agent"`
	State      string    `json:"state"`
	Kind       string    `json:"kind,omitempty"`
	// Reason is why a failed turn ended, with kind error.
	Reason string     `json:"reason,omitempty"`
	Turn   string     `json:"turn,omitempty"`
	Since  *time.Time `json:"since,omitempty"`
	Cwd    string     `json:"cwd,omitempty"`
	// Runtime is how the session runs: in a terminal's own agent process, or
	// in a background service; "" when its hooks did not say.
	Runtime string `json:"runtime,omitempty"`
	// Transcript is where the agent writes the session's transcript.
	Transcript *eventlog.Transcript `json:"transcript,omitempty"`
	// Subagents are the session's running subagents.
	Subagents []string `json:"subagents,omitempty"`
	// Capabilities are the verbs some channel carries to the session; each
	// still checks its own gate when used.
	Capabilities []string `json:"capabilities"`
	// Requests are the prompts the session waits on the user for, by the ids
	// `answer` takes.
	Requests []eventlog.Request `json:"requests,omitempty"`
	// Owes are the answers the session owes the agents that asked it, oldest
	// first.
	Owes []eventlog.Obligation `json:"owes,omitempty"`
	// StartedBy is the first proven agent session whose tmag start of the
	// session recorded itself.
	StartedBy *eventlog.Actor `json:"started_by,omitempty"`
	// Answered is the last ask the session answered, and the turn that
	// answered it.
	Answered *eventlog.Answered `json:"answered,omitempty"`
	// Panes are the panes that show the session.
	Panes []Shown `json:"panes"`
}

// Pane is an agent client in a tmux pane and the session it shows, if any.
type Pane struct {
	Server string `json:"server"`
	ID     string `json:"id"`
	Target string `json:"target"`
	// Window is the name of the pane's window, as tmux shows it: a label the
	// person or a start gave it, or else what tmux named it after.
	Window  string `json:"window,omitempty"`
	Cwd     string `json:"cwd"`
	Command string `json:"command"`
	Agent   string `json:"agent"`
	// Session is the id of the session the pane shows; empty when tmag has
	// no proof of one.
	Session  string `json:"session,omitempty"`
	Evidence string `json:"evidence,omitempty"`
	View     string `json:"view,omitempty"`
}

// View is every session and every agent pane at one moment.
type View struct {
	Sessions []Session `json:"sessions"`
	Panes    []Pane    `json:"panes"`

	links   []attach.Link
	records []session.Record
	// here is the pane the caller runs in, as its process tree proves it:
	// names resolve in its tmux session.
	here *tmux.Pane
	// unlisted are the servers that listen but did not list their panes:
	// the view proves nothing of their panes (see attach.World.Unlisted).
	unlisted []string
}

// Build computes the view from the world and the stored sessions. It writes
// nothing: it shows what reconciliation would make of the world.
func Build(w *attach.World, recs []session.Record) View {
	live, _ := attach.Live(w, recs)
	v := View{Sessions: []Session{}, Panes: []Pane{}, records: live, unlisted: w.Unlisted}
	v.links = attach.Links(w, live)
	shown := map[[2]string][]Shown{}
	for _, l := range v.links {
		p := l.Client.Pane
		pane := Pane{Server: p.Server, ID: p.ID, Target: p.Target(), Window: p.WindowName, Cwd: p.Path, Command: p.Command, Agent: l.Client.Agent}
		if l.Session != nil {
			pane.Session, pane.Evidence, pane.View = l.Session.ID, l.Evidence, l.View
			key := [2]string{l.Session.Agent, l.Session.ID}
			shown[key] = append(shown[key], Shown{Server: p.Server, ID: p.ID, Evidence: l.Evidence, View: l.View})
		}
		v.Panes = append(v.Panes, pane)
	}
	for _, r := range live {
		v.Sessions = append(v.Sessions, sessionOf(r, shown[[2]string{r.Agent, r.ID}]))
	}
	sort.SliceStable(v.Panes, func(i, j int) bool {
		a, b := v.Panes[i], v.Panes[j]
		if a.Server != b.Server {
			return a.Server < b.Server
		}
		return a.Target < b.Target
	})
	sort.SliceStable(v.Sessions, func(i, j int) bool {
		a, b := v.Sessions[i], v.Sessions[j]
		if a.Agent != b.Agent {
			return a.Agent < b.Agent
		}
		return a.ID < b.ID
	})
	return v
}

// sessionOf is the view of the session r stores, shown in panes.
func sessionOf(r session.Record, panes []Shown) Session {
	s := Session{
		LastHookAt: r.LastHookAt,
		ID:         r.ID, Agent: r.Agent, State: r.State(), Kind: r.Kind(), Reason: r.Reason, Turn: r.Turn,
		Cwd: r.Cwd, Runtime: string(r.Host.Role), Transcript: r.TranscriptRef(), Subagents: r.RunningSubagents(),
		Capabilities: r.Capabilities(), Requests: r.RequestRefs(), Owes: r.Owes, StartedBy: r.StartedBy, Answered: r.Answered, Panes: panes,
	}
	if s.Panes == nil {
		s.Panes = []Shown{}
	}
	if !r.Since.IsZero() {
		since := r.Since
		s.Since = &since
	}
	return s
}

// record returns the stored record of a session the view shows.
func (v View) record(agent, id string) (session.Record, bool) {
	for _, r := range v.records {
		if r.Agent == agent && r.ID == id {
			return r, true
		}
	}
	return session.Record{}, false
}

// Calls are the tool calls session s runs, as its record keeps them, which
// no event reports (see session.Record.Running).
func (v View) Calls(s Session) []session.Call {
	rec, ok := v.record(s.Agent, s.ID)
	if !ok {
		return []session.Call{}
	}
	return rec.Running()
}

// PaneTitle is what the first pane that shows session s says it works on,
// from the title the view read with its panes (see TitleOf); "" when no
// pane shows it or its title names no work.
func (v View) PaneTitle(s Session) string {
	if len(s.Panes) == 0 {
		return ""
	}
	first := s.Panes[0]
	for _, l := range v.links {
		if p := l.Client.Pane; p.Server == first.Server && p.ID == first.ID {
			return TitleOf(p.Title, p.Path)
		}
	}
	return ""
}

// Session returns the session with the given agent and id.
func (v View) Session(agent, id string) (Session, bool) {
	for _, s := range v.Sessions {
		if s.Agent == agent && s.ID == id {
			return s, true
		}
	}
	return Session{}, false
}

// Load reads the world and the sessions and builds the view.
func Load(ctx context.Context, store session.Store) (View, *attach.World, error) {
	w, err := attach.Load(ctx)
	if err != nil {
		return View{}, nil, err
	}
	if err := ctx.Err(); err != nil {
		return View{}, nil, err
	}
	recs, _, err := store.All(ctx)
	if err != nil {
		return View{}, nil, err
	}
	if err := ctx.Err(); err != nil {
		return View{}, nil, err
	}
	v := Build(w, recs)
	if p, ok := w.Enclosing(os.Getpid()); ok {
		v.here = &p
	}
	return v, w, nil
}

// SessionIDs are the ids of the sessions a target resolves among, as Load's
// view holds them: every stored session but those whose host exited without
// SessionEnd. It reads the process table, not tmux.
func SessionIDs(ctx context.Context, store session.Store) ([]string, error) {
	recs, _, err := store.All(ctx)
	if err != nil {
		return nil, err
	}
	pt, err := proc.Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	live, _ := attach.Live(&attach.World{Proc: pt}, recs)
	ids := make([]string, len(live))
	for i, r := range live {
		ids[i] = r.ID
	}
	return ids, nil
}

// Snapshot is every session and pane as they are, after the event Seq: a
// follower applies the events after Seq to it. Events logged while the view
// was read may already be in it; they report sessions in full, so applying
// one again changes nothing.
type Snapshot struct {
	Seq    int64  `json:"seq"`
	Caller Caller `json:"caller"`
	View
}

// TakeSnapshot reads the log's head, then the view, once a native status
// file has ended any Claude turn, and closed any dialog, no hook reported.
// Events it logs are after Seq, so a follower applies them to the snapshot.
func TakeSnapshot(ctx context.Context, log *eventlog.Log) (Snapshot, error) {
	ctx, cancel := context.WithTimeout(ctx, eventlog.ReadTimeout)
	defer cancel()
	seq, err := log.Head(ctx)
	if err != nil {
		return Snapshot{}, err
	}
	store := session.Store{Dir: log.Dir}
	w, err := attach.Load(ctx)
	if err != nil {
		return Snapshot{}, err
	}
	recs, _, err := store.All(ctx)
	if err != nil {
		return Snapshot{}, err
	}
	env := attach.Env{Log: log, Store: store}
	for i := range recs {
		if err := env.FromStatus(ctx, w, &recs[i]); err != nil {
			return Snapshot{}, err
		}
	}
	v := Build(w, recs)
	c, err := callerFor(ctx, v, w)
	if err != nil {
		return Snapshot{}, err
	}
	return Snapshot{Seq: seq, Caller: c, View: v}, ctx.Err()
}

// Errors returned by target resolution and waiting. ErrUnlisted reports a
// pane of a tmux server that listens but did not list its panes when tmag
// looked: nothing tmag saw says whether an agent runs there, or whether the
// pane is gone.
var (
	ErrNotFound  = errors.New("no such agent")
	ErrAmbiguous = errors.New("ambiguous target")
	ErrEnded     = errors.New("agent session ended")
	ErrUnlisted  = errors.New("its tmux server did not list its panes")
)

var paneSpec = regexp.MustCompile(`^(?:(.+):)?(%\d+)$`)

// minIDPrefix is the shortest id prefix accepted as a target.
const minIDPrefix = 4

// Target is what a command addresses: a session, a pane, or both when the
// pane shows the session.
type Target struct {
	Session *Session
	Pane    *Pane
}

// Resolve finds what target names: a session id, whatever its length, or a
// unique prefix of at least minIDPrefix characters of one, a pane id (%N, on
// the caller's server), server:%N where server is a socket name or path, the
// exact name of a window in the caller's tmux session or of a session, or
// any other target-pane tmux takes (work:1.0, {last}, ...), which tmux
// resolves on the caller's server as its own commands would. A session
// shown by exactly one pane resolves to both.
func Resolve(ctx context.Context, v View, target string) (Target, error) {
	if m := paneSpec.FindStringSubmatch(target); m != nil {
		return paneTarget(v, eventlog.PaneRef{Server: paneServer(m[1]), ID: m[2]}, target)
	}
	var matches []int
	for i, s := range v.Sessions {
		if s.ID == target {
			matches = append(matches, i)
		}
	}
	if len(matches) == 0 && len(target) >= minIDPrefix {
		for i, s := range v.Sessions {
			if strings.HasPrefix(s.ID, target) {
				matches = append(matches, i)
			}
		}
	}
	switch len(matches) {
	case 0:
		// No session's: a pane, as tmux names it.
	case 1:
		s := v.Sessions[matches[0]]
		t := Target{Session: &s}
		if len(s.Panes) == 1 {
			for i := range v.Panes {
				if v.Panes[i].Server == s.Panes[0].Server && v.Panes[i].ID == s.Panes[0].ID {
					t.Pane = &v.Panes[i]
				}
			}
		}
		return t, nil
	default:
		return Target{}, fmt.Errorf("%w: %s matches %d sessions", ErrAmbiguous, target, len(matches))
	}
	ref, err := tmuxTarget(ctx, v.here, target)
	if err != nil {
		return Target{}, err
	}
	return paneTarget(v, ref, target)
}

// PaneOf returns the pane target names as a pane: a pane id, server:%N, a
// name, or a target-pane tmux resolves. The pane need not run an agent.
func PaneOf(ctx context.Context, v View, target string) (eventlog.PaneRef, error) {
	if m := paneSpec.FindStringSubmatch(target); m != nil {
		return eventlog.PaneRef{Server: paneServer(m[1]), ID: m[2]}, nil
	}
	return tmuxTarget(ctx, v.here, target)
}

// paneServer is the socket of server:%N, or the caller's server.
func paneServer(name string) string {
	if name == "" {
		return tmux.DefaultServer().Socket
	}
	return tmux.ServerByName(name).Socket
}

// tmuxTarget asks tmux which pane target names. A name is matched exactly:
// a window of the tmux session of the pane the caller runs in (here), or else
// of the session tmux takes as the caller's, and only when no window has it,
// a session. tmux alone would also take a prefix or a pattern of a name, so a
// name whose window closed would reach another agent.
func tmuxTarget(ctx context.Context, here *tmux.Pane, target string) (eventlog.PaneRef, error) {
	srv := tmux.DefaultServer()
	if !isName(target) {
		id, err := srv.PaneID(ctx, target)
		switch {
		case err == nil:
			return eventlog.PaneRef{Server: srv.Socket, ID: id}, nil
		case ctx.Err() != nil:
			return eventlog.PaneRef{}, ctx.Err()
		}
		return eventlog.PaneRef{}, fmt.Errorf("%w: %s is no session id, and tmux finds no pane by that target", ErrNotFound, target)
	}
	session := "" // tmux's current session
	if here != nil {
		srv, session = tmux.Server{Socket: here.Server}, "="+here.Session+":"
	}
	n, err := srv.WindowsNamed(ctx, session, target)
	exact := "=" + target + ":" // the session of that name
	switch {
	case err != nil && ctx.Err() != nil:
		return eventlog.PaneRef{}, ctx.Err()
	case err != nil:
		// No tmux session to have windows: a session of the name, if any.
	case n > 1:
		return eventlog.PaneRef{}, fmt.Errorf("%w: %s names %d windows of your tmux session", ErrAmbiguous, target, n)
	case n == 1:
		exact = strings.TrimSuffix(session, ":") + ":=" + target
	}
	id, err := srv.PaneID(ctx, exact)
	switch {
	case err == nil:
		return eventlog.PaneRef{Server: srv.Socket, ID: id}, nil
	case ctx.Err() != nil:
		return eventlog.PaneRef{}, ctx.Err()
	}
	return eventlog.PaneRef{}, fmt.Errorf("%w: %s is no session id, and no window of your tmux session or session has that exact name", ErrNotFound, target)
}

// isName reports whether target is a window's or session's name rather than
// tmux's own syntax: no separator of a session, window or pane, no window
// index, and none of the characters tmux starts an id, an exact match or a
// special target with.
func isName(target string) bool {
	if target == "" || strings.ContainsAny(target, ":.") || strings.Trim(target, "0123456789") == "" {
		return false
	}
	return !strings.ContainsRune("%@$={!^+-~", rune(target[0]))
}

// paneTarget is what a pane shows, as the view has it; typed is the target
// as given. A pane the view does not hold runs no agent, unless its server
// did not list its panes.
func paneTarget(v View, ref eventlog.PaneRef, typed string) (Target, error) {
	for i := range v.Panes {
		p := &v.Panes[i]
		if p.Server != ref.Server || p.ID != ref.ID {
			continue
		}
		t := Target{Pane: p}
		if p.Session != "" {
			if s, ok := v.Session(p.Agent, p.Session); ok {
				t.Session = &s
			}
		}
		return t, nil
	}
	where := ref.ID
	if typed != ref.ID {
		where = typed + " (" + ref.ID + ")"
	}
	if slices.Contains(v.unlisted, ref.Server) {
		return Target{}, fmt.Errorf("pane %s: %w", where, ErrUnlisted)
	}
	return Target{}, fmt.Errorf("%w in pane %s", ErrNotFound, where)
}

// SessionEvents returns the most recent events of one session, oldest first.
func SessionEvents(ctx context.Context, log *eventlog.Log, id string, limit int) ([]eventlog.Event, error) {
	all, err := log.Since(ctx, 0)
	if err != nil {
		return nil, err
	}
	var out []eventlog.Event
	for _, e := range all {
		if e.Session == id {
			out = append(out, e)
		}
	}
	if len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out, nil
}

// Title is what the agent in a pane says it works on, in the title it set
// for the pane (see title), read from tmux when asked and kept nowhere; ""
// when that title names no work.
func Title(ctx context.Context, server, pane string) string {
	p, err := tmux.Server{Socket: server}.Pane(ctx, pane)
	if err != nil {
		return ""
	}
	return TitleOf(p.Title, p.Path)
}

// TitleOf is what a pane's title, raw as tmux shows it, says of the work of
// the agent in it, the pane's directory being dir (see title).
func TitleOf(raw, dir string) string {
	host, _ := os.Hostname()
	return title(raw, dir, host)
}

// maxTitle bounds a title, in bytes.
const maxTitle = 128

// title is what a pane's title says of the agent's work: its first line,
// past the pictographs agents draw their state with, such as a spinner's
// frame or Claude Code's ✳, and past the π of Pi and oh-my-pi with the mark
// after it ("π - name - dir", "π ⠋ label"), its punctuation kept; without
// what an agent adds of where it runs, which says nothing of its work: of
// Codex's items, joined by " | ", the thread-id item and the name of the
// pane's directory or of one above it, whole or cut as Codex cuts it, and
// that name after Pi's last " - "; at most maxTitle bytes, cut at a
// character's boundary with an ellipsis. It is "" for a title that names no
// work: tmux's own, the host's name, and an agent's own before it has a
// task, Claude Code's name, a lone π, or that name alone, which Codex shows
// before its thread has a name, Pi for a session nobody named and oh-my-pi
// until it titles its session.
func title(t, dir, host string) string {
	if i := strings.IndexAny(t, "\n\v\f\r\u0085\u2028\u2029"); i >= 0 {
		t = t[:i]
	}
	t = strings.TrimLeftFunc(t, glyph)
	if rest, ok := strings.CutPrefix(t, "π"); ok {
		// Pi's and oh-my-pi's π stands alone or before a mark; a π that
		// starts a word or a phrase is the title's own.
		rest = strings.TrimLeftFunc(rest, unicode.IsSpace)
		if after := strings.TrimLeftFunc(rest, mark); after != rest || rest == "" {
			t = strings.TrimLeftFunc(after, unicode.IsSpace)
		}
	}
	places := placeNames(dir)
	var items []string
	for _, item := range strings.Split(t, " | ") {
		item = strings.TrimSpace(item)
		if item != "" && !places[item] && len(attach.TitleIDs(item)) == 0 {
			items = append(items, item)
		}
	}
	t = strings.Join(items, " | ")
	if i := strings.LastIndex(t, " - "); i >= 0 && places[t[i+len(" - "):]] {
		t = t[:i]
	}
	t = strings.TrimRightFunc(t, unicode.IsSpace)
	short, _, _ := strings.Cut(host, ".")
	switch t {
	case "", "Claude Code", host, short:
		return ""
	}
	if len(t) > maxTitle {
		end := maxTitle - len("…")
		for end > 0 && !utf8.RuneStart(t[end]) {
			end--
		}
		t = strings.TrimRightFunc(t[:end], unicode.IsSpace) + "…"
	}
	return t
}

// codexName is how many characters of a project's name Codex shows, and
// codexCut how many it keeps before "..." of a longer one.
const codexName, codexCut = 24, 21

// placeNames are the names an agent may show of where it runs: those of
// dir and of each directory above it, as Codex names its project by the
// top of its repository, or the folder its .codex is in, each also as
// Codex cuts a long one.
func placeNames(dir string) map[string]bool {
	names := map[string]bool{}
	for d := filepath.Clean(dir); dir != ""; d = filepath.Dir(d) {
		name := filepath.Base(d)
		if name == string(filepath.Separator) || name == "." {
			break
		}
		names[name] = true
		if utf8.RuneCountInString(name) > codexName {
			names[string([]rune(name)[:codexCut])+"..."] = true
		}
	}
	return names
}

// glyph reports whether r says nothing in words: a space, or a character
// beyond ASCII that is no letter, number, punctuation, or math or currency
// sign, as the pictographs agents draw their state with are, and what
// emoji and icons are made of.
func glyph(r rune) bool {
	if unicode.IsSpace(r) {
		return true
	}
	return r >= utf8.RuneSelf && !unicode.In(r, unicode.L, unicode.N, unicode.P, unicode.Sm, unicode.Sc)
}

// mark reports whether r belongs to the mark Pi and oh-my-pi put after
// their π, such as "-", ">", "⠋", ":" or "!": neither a space, a letter nor
// a number.
func mark(r rune) bool {
	return !unicode.IsSpace(r) && !unicode.IsLetter(r) && !unicode.IsNumber(r)
}
