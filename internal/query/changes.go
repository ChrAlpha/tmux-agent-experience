package query

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

// Changed is a file the work tree of an agent's directory changed against
// HEAD, or a base (see Base): its path from the repository's top, how
// (git's two status letters, staged then unstaged, "??" for an untracked
// file, "  " for one HEAD holds as the work tree does, which only a base
// lists), how it differs from the base (A added, M modified, D deleted, T
// of another type, "" for no difference left; for a file tmag does not
// compare, D when git deleted it, which the base held, "" when the base
// did not, A when only the base lacks it, M otherwise), and the lines
// added and removed between HEAD, or the base, and what the work tree
// holds, when tmag counted them: not for a binary file, a submodule, a file
// larger than maxFile or past maxRead in all, and not for a file whose
// attributes name a filter, which tmag does not run and says so.
type Changed struct {
	Path     string `json:"path"`
	Status   string `json:"status"`
	Since    string `json:"since,omitempty"`
	Added    *int   `json:"added,omitempty"`
	Removed  *int   `json:"removed,omitempty"`
	Binary   bool   `json:"binary,omitempty"`
	Filtered bool   `json:"filtered,omitempty"`
}

// Changes is what an agent's directory changed: the repository's top and
// its files, read from git when asked and kept nowhere, against HEAD or a
// base. Truncated says the list stops short of all of them.
type Changes struct {
	Dir       string    `json:"dir"`
	Top       string    `json:"top"`
	Base      *Base     `json:"base,omitempty"`
	Files     []Changed `json:"files"`
	Truncated bool      `json:"truncated,omitempty"`
}

// Base is what a read named to compare the work tree with instead of HEAD:
// the ref, the commit where HEAD's history meets its, and the commits HEAD
// has since, newest first, the last maxCommits of them after Earlier
// others. The files are then those the work tree holds otherwise than that
// commit, each with git's status against HEAD and how it differs from the
// base, and its lines added and removed between the base and the work tree.
type Base struct {
	Ref     string   `json:"ref"`
	Commit  string   `json:"commit"`
	Commits []Commit `json:"commits"`
	Earlier int      `json:"earlier_commits,omitempty"`
}

// Commit is a commit of HEAD's since a base: its id, its subject and when
// it was made.
type Commit struct {
	ID      string    `json:"id"`
	Subject string    `json:"subject"`
	At      time.Time `json:"at"`
}

// maxPatch bounds a file's patch as Diff prints it; maxChanged bounds how
// many files Changes lists, maxCommits how many commits a base lists, and
// maxSubject a commit's subject.
const (
	maxPatch   = 1 << 20
	maxChanged = 1000
	maxCommits = 50
	maxSubject = 256
)

// ErrNoRepository reports a directory in no git repository.
var ErrNoRepository = errors.New("no git repository")

// ErrNoPatch reports a file tmag shows no patch of: no changed file of the
// repository's, a submodule, one too large, or one whose attributes name a
// filter.
var ErrNoPatch = errors.New("no patch")

// ErrNoBase reports a base tmag cannot compare with: a ref that names no
// commit of the repository's, or whose history and HEAD's meet nowhere.
var ErrNoBase = errors.New("no base")

// dirOf is the directory of the agent target names: its session's, or else
// its pane's.
func dirOf(ctx context.Context, v View, target string) (string, error) {
	t, err := Resolve(ctx, v, target)
	switch {
	case err != nil:
		return "", err
	case t.Session != nil && t.Session.Cwd != "":
		return t.Session.Cwd, nil
	case t.Pane != nil && t.Pane.Cwd != "":
		return t.Pane.Cwd, nil
	}
	return "", fmt.Errorf("%w: tmag knows no directory of %s", ErrNotFound, target)
}

// ListChanges lists what the work tree of target's directory changed
// against HEAD, or since it left the ref base names, untracked files
// included, as git status reports it, with the lines each added and removed
// as far as tmag counted them.
func ListChanges(ctx context.Context, v View, target string, base *string) (Changes, error) {
	dir, err := dirOf(ctx, v, target)
	if err != nil {
		return Changes{}, err
	}
	return changesIn(ctx, dir, base)
}

// ChangesIn lists what the work tree of directory dir changed, as
// ListChanges does for an agent's, whether or not a session runs there.
func ChangesIn(ctx context.Context, dir string, base *string) (Changes, error) {
	if err := placed(dir); err != nil {
		return Changes{}, err
	}
	return changesIn(ctx, dir, base)
}

// placed checks that dir is an absolute path in its shortest form that names
// a directory: a path with . or .. elements may name another directory than
// its shortest form does, through a link, and tmag reads none it would not
// start in.
func placed(dir string) error {
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir {
		return fmt.Errorf("%w: %q is no absolute path in its shortest form", errUsage, dir)
	}
	switch fi, err := os.Stat(dir); {
	case errors.Is(err, os.ErrNotExist), errors.Is(err, syscall.ENOTDIR), err == nil && !fi.IsDir():
		return fmt.Errorf("%s is %w", dir, ErrNotDir)
	case err != nil:
		return err
	}
	return nil
}

// changesIn lists what the work tree of dir changed, as ListChanges does.
func changesIn(ctx context.Context, dir string, base *string) (Changes, error) {
	g, err := openView(ctx, dir)
	if err != nil {
		return Changes{}, err
	}
	defer g.close()
	c := Changes{Dir: dir, Top: g.top}
	if base == nil {
		if c.Files, c.Truncated, err = g.status(ctx); err != nil {
			return Changes{}, err
		}
		if err := g.count(ctx, c.Files); err != nil {
			return Changes{}, err
		}
		return c, nil
	}
	// The files, their counts and how they differ from the base come from
	// git status against the base; then each takes its status against HEAD.
	if err := g.against(ctx, *base); err != nil {
		return Changes{}, err
	}
	commits, earlier, err := g.commits(ctx)
	if err != nil {
		return Changes{}, err
	}
	c.Base = &Base{Ref: *base, Commit: g.base, Commits: commits, Earlier: earlier}
	if c.Files, c.Truncated, err = g.status(ctx); err != nil {
		return Changes{}, err
	}
	if err := g.count(ctx, c.Files); err != nil {
		return Changes{}, err
	}
	if err := g.headStatus(ctx, c.Files); err != nil {
		return Changes{}, err
	}
	return c, nil
}

// headStatus gives files, which a view against a base listed, their status
// against HEAD: an untracked file's is that, and a tracked one's what git
// status says of its path against HEAD, or "  " when it says nothing, as
// for a file HEAD holds as the work tree does.
func (g *gitView) headStatus(ctx context.Context, files []Changed) error {
	if len(files) == 0 {
		return nil
	}
	var paths []string
	for _, f := range files {
		if f.Status != "??" && !slices.Contains(paths, f.Path) {
			paths = append(paths, f.Path)
		}
	}
	tracked := map[string]string{}
	if len(paths) > 0 {
		now, err := g.statusAt(ctx, g.head, paths)
		if err != nil {
			return err
		}
		for _, f := range now {
			if f.Status != "??" {
				tracked[f.Path] = f.Status
			}
		}
	}
	for i := range files {
		if files[i].Status != "??" {
			files[i].Status = cmp.Or(tracked[files[i].Path], "  ")
		}
	}
	return nil
}

// count gives files the lines added and removed between HEAD and what the
// work tree holds, in one tree of what it holds at all of them.
func (g *gitView) count(ctx context.Context, files []Changed) error {
	if len(files) == 0 {
		return nil
	}
	sides, err := g.sides(ctx, files, maxRead)
	if err != nil {
		return err
	}
	var entries []entry
	var paths []string
	for p, s := range sides {
		if s.compared {
			entries = append(entries, s.entry)
			paths = append(paths, p)
		}
	}
	tree, err := g.tree(ctx, true, entries)
	if err != nil {
		return err
	}
	n, err := g.counts(ctx, g.base, tree, paths)
	if err != nil {
		return err
	}
	var kinds map[string]string
	if g.compared {
		if kinds, err = g.kinds(ctx, g.base, tree, paths); err != nil {
			return err
		}
	}
	for i := range files {
		f := &files[i]
		s := sides[f.Path]
		switch {
		case !g.compared:
		case s.compared:
			f.Since = kinds[f.Path]
		case f.Status != "??" && strings.ContainsRune(f.Status, 'D') && s.head.mode == "":
			// added, then deleted: neither the base nor the work tree holds it
		case f.Status != "??" && strings.ContainsRune(f.Status, 'D'):
			f.Since = "D"
		case s.head.mode == "":
			f.Since = "A"
		default:
			f.Since = "M"
		}
		c, counted := n[f.Path]
		switch {
		case s.filter != "":
			f.Filtered = true
		case !s.compared:
		case counted && c[0] < 0:
			f.Binary = true
		default: // not in git's count: HEAD has what the work tree holds
			f.Added, f.Removed = &c[0], &c[1]
		}
	}
	return nil
}

// side is what tmag compares of a path against HEAD: HEAD's entry, and the
// entry the work tree gives it, mode "0" when it gives none; or why tmag
// compares nothing.
type side struct {
	head     gitEntry
	entry    entry
	compared bool
	filter   string // the filter the attributes name
	why      string // why it compares nothing
}

// sides decides, for each path of files, what tmag compares, reading the
// work tree within budget. The work tree gives a path what it holds there
// only when git keeps the path in its index, or reports it untracked: a file
// git ignores holds nothing, nor does a path through a symbolic link, and a
// directory or device where git kept a file stands for its deletion. A
// submodule in the index or in HEAD, and a file whose attributes name a
// filter, are not compared. A file takes its mode as git adds it: where the
// work tree holds no symbolic links, a file whose index entry is one stands
// for it, and where git counts no executable bit, a file keeps its index
// entry's mode, or is not executable.
func (g *gitView) sides(ctx context.Context, files []Changed, budget int64) (map[string]*side, error) {
	var paths []string
	untracked := map[string]bool{}
	for _, f := range files {
		if !slices.Contains(paths, f.Path) {
			paths = append(paths, f.Path)
		}
		untracked[f.Path] = untracked[f.Path] || f.Status == "??"
	}
	// An untracked path is in no index: asking for it would list whatever
	// the index holds below it.
	tracked, err := g.indexed(ctx, slices.DeleteFunc(slices.Clone(paths), func(p string) bool { return untracked[p] }))
	if err != nil {
		return nil, err
	}
	head, err := g.inHEAD(ctx, paths)
	if err != nil {
		return nil, err
	}
	attrs, err := g.attributes(ctx, paths)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(g.top)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	sides, toHash := map[string]*side{}, map[string]held{}
	for _, p := range paths {
		s := &side{head: head[p], entry: entry{path: p, mode: "0"}}
		sides[p] = s
		index, inIndex := tracked[p]
		known := index.mode
		if known == "" {
			known = head[p].mode
		}
		value, ok := attrs[p]
		switch {
		case index.mode == "160000" || head[p].mode == "160000":
			s.why = "is a submodule"
			continue
		case !ok:
			s.why = "has no attributes git reported"
			continue
		case filtered(value):
			s.filter, s.why = value, "is kept through the filter "+value+", which tmag does not run"
			continue
		}
		var h held
		limit := min(maxFile, budget)
		if inIndex || untracked[p] {
			h, err = readHeld(root, p, limit)
			budget = max(0, budget-h.read)
			if err != nil {
				s.why = "could not be read: " + err.Error()
				continue
			}
		}
		switch {
		case h.large:
			s.why = fmt.Sprintf("is larger than the %d bytes tmag reads", limit)
			continue
		case h.other && known == "":
			s.why = "is no file"
			continue
		case h.mode != "" && !h.other:
			regular := h.mode != "120000"
			switch {
			case regular && !g.symlinks && index.mode == "120000":
				h.mode = "120000"
			case regular && !g.filemode && (index.mode == "100644" || index.mode == "100755"):
				h.mode = index.mode
			case regular && !g.filemode:
				h.mode = "100644"
			}
			toHash[p] = h
		}
		s.compared = true
	}
	names := g.hashAll(ctx, toHash)
	for p, h := range toHash {
		if names[p] == "" {
			sides[p].compared, sides[p].why = false, "could not be hashed"
			continue
		}
		sides[p].entry = entry{path: p, mode: h.mode, name: names[p]}
	}
	return sides, nil
}

// Diff is the patch of one changed file of target's directory, between
// HEAD, or where it left the ref base names, and what the work tree holds,
// cut at maxPatch: a file git status reports, named by its path from the
// repository's top, compared as ListChanges compares it and alone, so a
// patch shows no other path, nothing outside the repository and no file git
// ignores. With a base, it also names the commit it compared with, as a
// list names it, so that a reader can tell a patch and a list of one base.
func Diff(ctx context.Context, v View, target, file string, base *string) (patch, commit string, err error) {
	dir, err := dirOf(ctx, v, target)
	if err != nil {
		return "", "", err
	}
	return diffIn(ctx, dir, file, base)
}

// DiffIn is the patch of file in directory dir, as Diff gives an agent's,
// whether or not a session runs there.
func DiffIn(ctx context.Context, dir, file string, base *string) (patch, commit string, err error) {
	if err := placed(dir); err != nil {
		return "", "", err
	}
	return diffIn(ctx, dir, file, base)
}

// diffIn is the patch of file in dir, as Diff gives it.
func diffIn(ctx context.Context, dir, file string, base *string) (patch, commit string, err error) {
	g, err := openView(ctx, dir)
	if err != nil {
		return "", "", err
	}
	defer g.close()
	if base != nil {
		if err := g.against(ctx, *base); err != nil {
			return "", "", err
		}
		commit = g.base
	}
	patch, err = g.patch(ctx, file)
	return patch, commit, err
}

// patch is the patch of file, as Diff gives it.
func (g *gitView) patch(ctx context.Context, file string) (string, error) {
	rel := filepath.Clean(file)
	if filepath.IsAbs(file) || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("%w: %s is no path in %s", ErrNoPatch, file, g.top)
	}
	files, _, err := g.status(ctx, rel)
	if err != nil {
		return "", fmt.Errorf("%w: %s is no changed file in %s: %w", ErrNoPatch, file, g.top, err)
	}
	files = slices.DeleteFunc(files, func(f Changed) bool { return f.Path != rel })
	if len(files) == 0 {
		return "", fmt.Errorf("%w: %s is no changed file in %s", ErrNoPatch, file, g.top)
	}
	sides, err := g.sides(ctx, files, maxFile)
	if err != nil {
		return "", err
	}
	s := sides[rel]
	if !s.compared {
		return "", fmt.Errorf("%w: %s %s", ErrNoPatch, file, s.why)
	}
	var was, is []entry
	if m := s.head.mode; m == "100644" || m == "100755" || m == "120000" {
		was = []entry{{path: rel, mode: m, name: s.head.name}}
	}
	if s.entry.mode != "0" {
		is = []entry{s.entry}
	}
	from, err := g.tree(ctx, false, was)
	if err != nil {
		return "", err
	}
	to, err := g.tree(ctx, false, is)
	if err != nil {
		return "", err
	}
	patch, cut, err := g.run(ctx, g.index, nil, "diff-tree", "-p", "-r", "--no-renames", "--no-ext-diff", "--no-textconv", from, to)
	if err != nil {
		return "", err
	}
	if cut || len(patch) > maxPatch {
		patch = patch[:min(len(patch), maxPatch)] + "\n[cut at 1 MiB]\n"
	}
	return patch, nil
}
