//go:build linux

package proc

import (
	"context"
	"os"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
)

// snapshot reads every process through /proc with raw system calls. It reads
// stat for every pid, cmdline only for names that can be an agent or
// launcher, and walks pids with a small bounded worker pool.
func snapshot(ctx context.Context) ([]Process, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if _, err := os.Stat("/proc/self/stat"); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, err
	}
	var pids []int
	for _, e := range entries {
		if pid, err := strconv.Atoi(e.Name()); err == nil {
			pids = append(pids, pid)
		}
	}
	ps := make([]Process, len(pids))
	ok := make([]bool, len(pids))
	var next atomic.Int64
	var wg sync.WaitGroup
	var mu sync.Mutex
	var firstErr error
	workers := min(8, runtime.GOMAXPROCS(0))
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				i := int(next.Add(1) - 1)
				if i >= len(pids) {
					return
				}
				if err := ctx.Err(); err != nil {
					mu.Lock()
					if firstErr == nil {
						firstErr = err
					}
					mu.Unlock()
					return
				}
				p, found := readProcEntry(ctx, pids[i], false)
				if !found {
					if ctx.Err() != nil {
						mu.Lock()
						if firstErr == nil {
							firstErr = ctx.Err()
						}
						mu.Unlock()
						return
					}
					if _, err := os.Stat("/proc/" + strconv.Itoa(pids[i])); os.IsNotExist(err) {
						continue
					}
					p = Process{PID: pids[i], Uncertain: true}
				}
				ps[i], ok[i] = p, true
			}
		}()
	}
	wg.Wait()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if firstErr != nil {
		return nil, firstErr
	}
	out := make([]Process, 0, len(pids))
	for i, p := range ps {
		if ok[i] {
			out = append(out, p)
		}
	}
	return out, nil
}

// lineage reads pid and all its ancestors. The table is incomplete by
// construction: it proves nothing about processes outside the lineage.
func lineage(ctx context.Context, pid int) (*Table, error) {
	if pid <= 0 {
		return nil, os.ErrInvalid
	}
	var ps []Process
	seen := map[int]bool{}
	for pid > 0 && !seen[pid] {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// A hook's few ancestors are read in full: its proof names the
		// program each runs, whatever its process is called.
		p, ok := readProcEntry(ctx, pid, true)
		if !ok {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			if len(ps) == 0 {
				return nil, os.ErrInvalid
			}
			break
		}
		ps = append(ps, p)
		seen[pid] = true
		pid = p.PPID
	}
	return newIncompleteTable(ps), nil
}

// running reads one /proc entry. An entry that exists but cannot be read
// counts as running; one of a process that exited, which its parent has
// yet to reap, does not.
func running(ctx context.Context, pid int, start string) bool {
	p, ok := readProcEntry(ctx, pid, false)
	if ctx.Err() != nil {
		return true
	}
	if !ok {
		_, err := os.Stat("/proc/" + strconv.Itoa(pid))
		return !os.IsNotExist(err)
	}
	return !p.exited && (start == "" || p.Start == start)
}

// gone reads the one process.
func gone(ctx context.Context, pid int, start string) bool { return !running(ctx, pid, start) }

// find reads one /proc entry. One of a process that exited, which its
// parent has yet to reap, runs no more.
func find(ctx context.Context, pid int) (Process, bool, error) {
	p, ok := readProcEntry(ctx, pid, false)
	if err := ctx.Err(); err != nil {
		return Process{}, false, err
	}
	if !ok || p.exited {
		return Process{}, false, nil
	}
	return p, true, nil
}

// readProcEntry reads one /proc entry: stat always, cmdline when all asks
// for it or the executable name can be an agent or launcher.
func readProcEntry(ctx context.Context, pid int, all bool) (Process, bool) {
	dir := "/proc/" + strconv.Itoa(pid)
	stat, err := readProcFile(ctx, dir+"/stat", 64<<10)
	if err != nil {
		return Process{}, false
	}
	p, ok := parseProcStat(pid, stat)
	if !ok {
		return Process{}, false
	}
	if all || candidateCommand(p.Comm) {
		if cmdline, err := readProcFile(ctx, dir+"/cmdline", 4<<20); err == nil {
			setCommandLine(&p, cmdline)
		}
	}
	return p, true
}

// readProcFile reads a /proc file with raw system calls, stopping at limit.
func readProcFile(ctx context.Context, path string, limit int) ([]byte, error) {
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	defer syscall.Close(fd)
	buf := make([]byte, 0, min(limit, 4096))
	tmp := make([]byte, 4096)
	for len(buf) < limit {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		n, err := syscall.Read(fd, tmp)
		if n > 0 {
			buf = append(buf, tmp[:min(n, limit-len(buf))]...)
		}
		if err == syscall.EINTR {
			continue
		}
		if err != nil {
			return nil, err
		}
		if n == 0 {
			break
		}
	}
	return buf, nil
}
