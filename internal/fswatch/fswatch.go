// Package fswatch wakes a reader when files change or a process exits, as
// the kernel tells it: inotify and pidfd on Linux, kqueue on macOS. Where the
// kernel cannot tell, a Watcher polls instead and Exit stays silent, so a
// reader that keeps its own slow checks works the same everywhere, only
// sooner where the kernel helps.
package fswatch

import (
	"context"
	"time"
)

// Watcher wakes its reader when one of the files it watches changes.
type Watcher struct {
	// C holds a value once Watch returns, and receives one after any of the
	// files is created, written, renamed or removed. Values coalesce, and
	// some come with no change: a reader looks at what it watches whenever
	// one comes.
	C <-chan struct{}

	k    *kernel // the kernel's watch, nil when it could not watch
	quit chan struct{}
}

// Watch watches files, which need not exist, in directories that must. The
// kernel tells it of their changes; where it cannot, on another system, when
// a directory is missing, past a limit on watches, or once a directory goes
// away, C receives a value every poll instead, for as long as the Watcher
// lives. Close stops it.
func Watch(poll time.Duration, files ...string) *Watcher {
	c := make(chan struct{}, 1)
	c <- struct{}{} // what changed before the watch began is the reader's to read
	w := &Watcher{C: c, quit: make(chan struct{})}
	if k, err := watch(files); err == nil {
		w.k = k
	}
	go w.run(c, poll)
	return w
}

// run relays the kernel's word, then polls, until Close. It alone releases
// the kernel's watch, once Close stopped it: Linux takes milliseconds to let
// go of an inotify instance, which no reader need wait for.
func (w *Watcher) run(c chan<- struct{}, poll time.Duration) {
	if w.k != nil {
		defer w.k.close()
		w.k.run(c) // until Close, or until the kernel can tell no more
		notify(c)  // of what changed as it stopped telling
	}
	t := time.NewTicker(poll)
	defer t.Stop()
	for {
		select {
		case <-w.quit:
			return
		case <-t.C:
			notify(c)
		}
	}
}

// Close stops the watcher, and is called once. What the watcher holds is
// released right after.
func (w *Watcher) Close() {
	if w.k != nil {
		w.k.interrupt() // before quit, after which run releases what interrupt uses
	}
	close(w.quit)
}

// Exit sends on c, without blocking, once the process pid (> 0) has exited,
// unless ctx ends first, and releases what it holds then. Where the kernel
// cannot tell, it sends nothing. The kernel tells of the process the pid
// named when Exit began: a caller that means one process checks that it runs
// after Exit, and checks again when c receives.
func Exit(ctx context.Context, pid int, c chan<- struct{}) { exit(ctx, pid, c) }

// notify wakes c's reader, unless a wake is already pending.
func notify(c chan<- struct{}) {
	select {
	case c <- struct{}{}:
	default:
	}
}
