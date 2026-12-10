//go:build !linux

package proc

import (
	"context"
	"syscall"
)

// snapshot reads every process from ps.
func snapshot(ctx context.Context) ([]Process, error) { return readPS(ctx) }

// lineage reads the full table from ps: without /proc no single process can
// be read alone.
func lineage(ctx context.Context, _ int) (*Table, error) {
	t, err := Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	t.complete = false
	return t, nil
}

// running reads the full table from ps.
func running(ctx context.Context, pid int, start string) bool {
	t, err := Snapshot(ctx)
	return err != nil || t.Alive(pid, start)
}

// find reads the full table from ps.
func find(ctx context.Context, pid int) (Process, bool, error) {
	t, err := Snapshot(ctx)
	if err != nil {
		return Process{}, false, err
	}
	p, ok := t.Get(pid)
	return p, ok, nil
}

// gone asks the kernel whether the pid names any process.
func gone(_ context.Context, pid int, _ string) bool { return syscall.Kill(pid, 0) == syscall.ESRCH }
