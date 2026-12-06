//go:build darwin

package fswatch

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

// written are a vnode's events that change it: a directory's entries, or a
// file's contents. left, those after which it is no longer at its path.
const (
	written = syscall.NOTE_WRITE | syscall.NOTE_EXTEND
	left    = syscall.NOTE_DELETE | syscall.NOTE_RENAME | syscall.NOTE_REVOKE
)

// kernel watches each file and its directory with kqueue. A directory's
// vnode tells when its entries change, not when a file in it is written; a
// file's vnode tells when it is written, and stays with the file once it is
// renamed away. So whenever a directory changes or a file leaves its path,
// each path's watch moves to the file the path names then: the event log's
// next current file after a rotation, or a session record that an update
// renamed over the last. A directory's change that moves no path's watch
// changed only other files, and wakes nobody.
type kernel struct {
	kq    int
	dirs  map[int]bool // the directories' descriptors
	files []vnode
}

// vnode is a watched path and the file it named when last looked at; fd is
// -1 while it names none.
type vnode struct {
	path string
	fd   int
	dev  int32
	ino  uint64
}

func watch(files []string) (*kernel, error) {
	kq, err := syscall.Kqueue()
	if err != nil {
		return nil, err
	}
	k := &kernel{kq: kq, dirs: map[int]bool{}}
	// The user event that interrupt triggers.
	if err := change(kq, 0, syscall.EVFILT_USER, syscall.EV_ADD|syscall.EV_CLEAR, 0); err != nil {
		k.close()
		return nil, err
	}
	seen := map[string]bool{}
	for _, file := range files {
		k.files = append(k.files, vnode{path: file, fd: -1})
		dir := filepath.Dir(file)
		if seen[dir] {
			continue
		}
		seen[dir] = true
		fd, err := syscall.Open(dir, syscall.O_EVTONLY|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
		if err == nil {
			k.dirs[fd] = true
			err = change(kq, fd, syscall.EVFILT_VNODE, syscall.EV_ADD|syscall.EV_CLEAR, written|left)
		}
		if err != nil {
			k.close()
			return nil, &os.PathError{Op: "watch", Path: dir, Err: err}
		}
	}
	k.arm()
	return k, nil
}

// arm watches the file each path names now, where it is not the one
// watched, and reports whether any path names another file than before. A
// path that names none waits for its directory to change.
func (k *kernel) arm() (moved bool) {
	for i := range k.files {
		v := &k.files[i]
		var st syscall.Stat_t
		if v.fd >= 0 && syscall.Stat(v.path, &st) == nil && st.Dev == v.dev && st.Ino == v.ino {
			continue
		}
		if v.fd >= 0 {
			_ = syscall.Close(v.fd)
			v.fd, moved = -1, true
		}
		fd, err := syscall.Open(v.path, syscall.O_EVTONLY|syscall.O_CLOEXEC, 0)
		if err != nil {
			continue
		}
		moved = true
		if err := syscall.Fstat(fd, &st); err != nil || change(k.kq, fd, syscall.EVFILT_VNODE, syscall.EV_ADD|syscall.EV_CLEAR, written|left) != nil {
			_ = syscall.Close(fd)
			continue
		}
		v.fd, v.dev, v.ino = fd, st.Dev, st.Ino
	}
	return moved
}

// run wakes c for each batch of events that changes a watched file, or the
// file a path names, until interrupt triggers the user event or a directory
// leaves its path.
func (k *kernel) run(c chan<- struct{}) {
	events := make([]syscall.Kevent_t, 16)
	for {
		n, err := syscall.Kevent(k.kq, nil, events, nil)
		if errors.Is(err, syscall.EINTR) {
			continue
		}
		if err != nil {
			return
		}
		wake, rearm := false, false
		for _, ev := range events[:n] {
			dir := ev.Filter == syscall.EVFILT_VNODE && k.dirs[int(ev.Ident)]
			switch {
			case ev.Filter == syscall.EVFILT_USER, dir && ev.Fflags&left != 0:
				return
			case dir:
				rearm = true
			default:
				wake, rearm = true, rearm || ev.Fflags&left != 0
			}
		}
		if rearm && k.arm() {
			wake = true
		}
		if wake {
			notify(c)
		}
	}
}

// interrupt ends run, from any goroutine.
func (k *kernel) interrupt() { _ = change(k.kq, 0, syscall.EVFILT_USER, 0, syscall.NOTE_TRIGGER) }

func (k *kernel) close() {
	for _, v := range k.files {
		if v.fd >= 0 {
			_ = syscall.Close(v.fd)
		}
	}
	for fd := range k.dirs {
		_ = syscall.Close(fd)
	}
	_ = syscall.Close(k.kq)
}

// change applies one change to kqueue kq, waiting for no event.
func change(kq, ident int, filter int16, flags uint16, fflags uint32) error {
	_, err := syscall.Kevent(kq, []syscall.Kevent_t{{Ident: uint64(ident), Filter: filter, Flags: flags, Fflags: fflags}}, nil, nil)
	return err
}

func exit(ctx context.Context, pid int, c chan<- struct{}) {
	kq, err := syscall.Kqueue()
	if err != nil {
		return
	}
	err = change(kq, pid, syscall.EVFILT_PROC, syscall.EV_ADD|syscall.EV_ONESHOT, syscall.NOTE_EXIT)
	if err == nil {
		err = change(kq, 0, syscall.EVFILT_USER, syscall.EV_ADD|syscall.EV_CLEAR, 0)
	}
	if err != nil {
		_ = syscall.Close(kq)
		if errors.Is(err, syscall.ESRCH) { // the process exited
			notify(c)
		}
		return
	}
	go func() {
		woken := make(chan struct{})
		stop := context.AfterFunc(ctx, func() {
			_ = change(kq, 0, syscall.EVFILT_USER, 0, syscall.NOTE_TRIGGER)
			close(woken)
		})
		events := make([]syscall.Kevent_t, 1)
		n, err := syscall.Kevent(kq, nil, events, nil)
		for errors.Is(err, syscall.EINTR) {
			n, err = syscall.Kevent(kq, nil, events, nil)
		}
		if !stop() {
			<-woken // the trigger is done with kq
		}
		_ = syscall.Close(kq)
		if err == nil && n == 1 && events[0].Filter == syscall.EVFILT_PROC {
			notify(c)
		}
	}()
}
