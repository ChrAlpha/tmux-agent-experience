package query

import (
	"context"
	"slices"
	"strings"

	"github.com/ChrAlpha/tmux-agent-experience/internal/attach"
	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// reads are where a read of one target reads the world: all of it, as Load
// does, or one pane and one process's lineage. Tests read worlds of their
// own.
var reads = struct {
	load    func(context.Context, session.Store) (View, *attach.World, error)
	pane    func(ctx context.Context, server, id string) (tmux.Pane, error)
	lineage func(ctx context.Context, pid int) (*proc.Table, error)
}{
	load: Load,
	pane: func(ctx context.Context, server, id string) (tmux.Pane, error) {
		return tmux.Server{Socket: server}.Pane(ctx, id)
	},
	lineage: proc.Lineage,
}

// LoadTarget is Load for a read of the one agent target names: a view in
// which Resolve finds target as it would in Load's. When target names one
// session by its id and what the session's record lists proves all Load
// would show of it, the view holds that session alone, read without listing
// every tmux server's panes or reading the whole process table; otherwise
// it is Load's.
func LoadTarget(ctx context.Context, store session.Store, target string) (View, error) {
	return loadTarget(ctx, store, target, true)
}

// LoadDir is LoadTarget for a read of the directory of the agent target
// names, as ListChanges and Diff read it: a session whose record names its
// directory is read without its panes, which the view then leaves out.
func LoadDir(ctx context.Context, store session.Store, target string) (View, error) {
	return loadTarget(ctx, store, target, false)
}

func loadTarget(ctx context.Context, store session.Store, target string, panes bool) (View, error) {
	if v, ok := sessionView(ctx, store, target, panes); ok {
		return v, nil
	}
	v, _, err := reads.load(ctx, store)
	return v, err
}

// sessionView is the view of the one session target names, built as Load
// builds its own, from a world of what the session's record lists: the
// pane, if any, and the lineage of its host, which is the client of a pane
// its hooks attached. It holds only while that world proves all Load would
// show of the session; ok is false otherwise.
//
// A record lists every pane attached to its session, and only an
// attachment shows a session of an agent other than Codex: a Codex pane may
// show its session by its title alone, listed nowhere. A record that lists
// no pane is read alone only for a service, whose hooks attach none; a
// terminal's may have attached one that its record lists again only once a
// full pass does (see attach.Reconcile). Several panes have as many
// clients, and lineages, each a ps where no single process can be read:
// they are left to Load.
func sessionView(ctx context.Context, store session.Store, target string, panes bool) (View, bool) {
	recs, _, err := store.All(ctx)
	if err != nil {
		return View{}, false
	}
	rec, ok := soleRecord(recs, target)
	if !ok {
		return View{}, false
	}
	w := &attach.World{}
	switch {
	case !panes && rec.Cwd != "":
	case rec.Agent == proc.Codex:
		return View{}, false
	case len(rec.Shown) == 0 && rec.Host.Role == proc.Service:
	case len(rec.Shown) == 1:
		p, err := reads.pane(ctx, rec.Shown[0].Server, rec.Shown[0].Pane)
		if err != nil {
			return View{}, false
		}
		w.Panes = []tmux.Pane{p}
	default:
		return View{}, false
	}
	// The pane first, then the processes, as Load reads them.
	if w.Proc, err = reads.lineage(ctx, rec.Host.PID); err != nil {
		return View{}, false
	}
	v := Build(w, []session.Record{rec})
	// The host runs, and the pane read, if any, shows the session. A client
	// that does not hold its terminal, one suspended say, may have beside it
	// an agent its shell started since, which Load's whole process table
	// would find first in the pane (see attach.World.ClientIn), and which no
	// lineage shows.
	if len(v.Sessions) != 1 || len(v.Sessions[0].Panes) != len(w.Panes) ||
		slices.ContainsFunc(v.links, func(l attach.Link) bool { return !l.Client.Foreground() }) {
		return View{}, false
	}
	return v, ctx.Err() == nil
}

// soleRecord is the stored record target names as Resolve names a session,
// by its id, or else by a prefix of at least minIDPrefix characters, when
// it names no other: of several, some may have ended, which only Load's
// process table tells. No id holds the % of a pane's target.
func soleRecord(recs []session.Record, target string) (session.Record, bool) {
	var found []session.Record
	for _, r := range recs {
		if r.ID == target {
			found = append(found, r)
		}
	}
	if len(found) == 0 && len(target) >= minIDPrefix {
		for _, r := range recs {
			if strings.HasPrefix(r.ID, target) {
				found = append(found, r)
			}
		}
	}
	if len(found) != 1 {
		return session.Record{}, false
	}
	return found[0], true
}
