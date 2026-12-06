//go:build linux

package fswatch

import (
	"bytes"
	"context"
	"encoding/binary"
	"os"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"
)

// changed are a directory's events that change a file in it; ended, those
// after which the watch no longer shows the directory at its path.
const (
	changed = syscall.IN_CREATE | syscall.IN_MODIFY | syscall.IN_MOVED_FROM | syscall.IN_MOVED_TO | syscall.IN_DELETE
	ended   = syscall.IN_DELETE_SELF | syscall.IN_MOVE_SELF | syscall.IN_IGNORED | syscall.IN_UNMOUNT
)

// kernel watches the files' directories with inotify and picks out the
// files' events by name, so that it follows a name to whatever file holds
// it: the event log's current file once rotation renames it away, or a
// session record that an update renames over.
type kernel struct {
	f     *os.File                // the inotify instance, read through the runtime's poller
	names map[int]map[string]bool // the names watched in each directory, by its watch descriptor
}

func watch(files []string) (*kernel, error) {
	fd, err := syscall.InotifyInit1(syscall.IN_NONBLOCK | syscall.IN_CLOEXEC)
	if err != nil {
		return nil, err
	}
	k := &kernel{f: os.NewFile(uintptr(fd), "inotify"), names: map[int]map[string]bool{}}
	for _, file := range files {
		dir := filepath.Dir(file)
		wd, err := syscall.InotifyAddWatch(fd, dir, changed|syscall.IN_DELETE_SELF|syscall.IN_MOVE_SELF|syscall.IN_ONLYDIR)
		if err != nil {
			k.close()
			return nil, &os.PathError{Op: "watch", Path: dir, Err: err}
		}
		if k.names[wd] == nil {
			k.names[wd] = map[string]bool{}
		}
		k.names[wd][filepath.Base(file)] = true
	}
	return k, nil
}

// run wakes c for each read of events that names a watched file, until
// interrupt or until a directory leaves its path. A queue that overflowed
// lost events, any of which may have named one.
func (k *kernel) run(c chan<- struct{}) {
	buf := make([]byte, 4096) // room for 15 events with a name of NAME_MAX
	for {
		n, err := k.f.Read(buf)
		if err != nil {
			return
		}
		wake := false
		for off := 0; off+syscall.SizeofInotifyEvent <= n; {
			wd := int(int32(binary.NativeEndian.Uint32(buf[off:])))
			mask := binary.NativeEndian.Uint32(buf[off+4:])
			name := buf[off+syscall.SizeofInotifyEvent:][:binary.NativeEndian.Uint32(buf[off+12:])]
			off += syscall.SizeofInotifyEvent + len(name)
			switch {
			case mask&ended != 0:
				return
			case mask&syscall.IN_Q_OVERFLOW != 0, k.names[wd][string(bytes.TrimRight(name, "\x00"))]:
				wake = true
			}
		}
		if wake {
			notify(c)
		}
	}
}

// interrupt ends run, from any goroutine: a deadline past wakes its read.
func (k *kernel) interrupt() { _ = k.f.SetReadDeadline(time.Unix(1, 0)) }

func (k *kernel) close() { _ = k.f.Close() }

// pidfdOpen is pidfd_open(2), of Linux 5.3, numbered alike on every
// architecture tmag is built for.
const pidfdOpen = 434

func exit(ctx context.Context, pid int, c chan<- struct{}) {
	fd, _, errno := syscall.Syscall(pidfdOpen, uintptr(pid), 0, 0)
	switch errno {
	case 0:
	case syscall.ESRCH: // the process exited, and was reaped
		notify(c)
		return
	default: // an older kernel, or a process not ours to watch
		return
	}
	// The kernel sets a pidfd close-on-exec; non-blocking makes it the
	// runtime poller's, which closing it wakes.
	if syscall.SetNonblock(int(fd), true) != nil {
		_ = syscall.Close(int(fd))
		return
	}
	f := os.NewFile(fd, "pidfd")
	raw, err := f.SyscallConn()
	if err != nil {
		_ = f.Close()
		return
	}
	stop := context.AfterFunc(ctx, func() { _ = f.Close() })
	go func() {
		// A pidfd polls readable once its process exits and has nothing to
		// read: each look polls it, which also sees an exit that came before
		// the runtime's poller first did.
		err := raw.Read(readable)
		stop()
		_ = f.Close()
		if err == nil {
			notify(c)
		}
	}()
}

// readable polls fd once, without waiting, and reports whether it is
// readable.
func readable(fd uintptr) bool {
	const pollIn = 0x1
	p := struct {
		fd              int32
		events, revents int16
	}{fd: int32(fd), events: pollIn}
	var now syscall.Timespec
	for {
		n, _, errno := syscall.Syscall6(syscall.SYS_PPOLL, uintptr(unsafe.Pointer(&p)), 1, uintptr(unsafe.Pointer(&now)), 0, 0, 0)
		if errno != syscall.EINTR {
			return errno == 0 && n > 0
		}
	}
}
