package claudestatus

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
)

func write(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "1.json")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestReadKeepsOnlyTheStatusFields(t *testing.T) {
	path := write(t, `{"sessionId":"s1","status":"idle","statusUpdatedAt":1700000000123,"procStart":"42","model":"secret"}`)
	s, err := Read(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if s.SessionID != "s1" || s.Status != "idle" || s.StatusUpdatedAt != 1700000000123 || s.ProcStart != "42" {
		t.Fatalf("status = %+v", s)
	}
}

func TestReadRejectsWhatIsNotAStatusFile(t *testing.T) {
	for name, body := range map[string]string{
		"malformed":     `{`,
		"not an object": `[]`,
		"too large":     `{"sessionId":"` + strings.Repeat("s", MaxBytes) + `"}`,
		"empty":         ``,
	} {
		if _, err := Read(context.Background(), write(t, body)); err == nil {
			t.Errorf("%s: Read succeeded", name)
		}
	}
	if _, err := Read(context.Background(), filepath.Join(t.TempDir(), "missing.json")); err == nil {
		t.Error("a missing file was read")
	}
}

// A status file says what its session's state is only for that session, and
// only once it changed after the time given: then idle and busy each say that
// no dialog of its main agent is up, and waiting says nothing.
func TestSaysWhatOnlyALaterStatusOfTheSessionTells(t *testing.T) {
	last := time.Unix(1700000000, 0)
	later := last.Add(140 * time.Millisecond).UnixMilli()
	status := func(state string, updated int64) Status {
		return Status{SessionID: "s1", Status: state, StatusUpdatedAt: updated, ProcStart: "42"}
	}
	for name, c := range map[string]struct {
		s       Status
		session string
		want    string
	}{
		"idle":            {status(Idle, later), "s1", Idle},
		"busy":            {status(Busy, later), "s1", Busy},
		"waiting":         {status("waiting", later), "s1", ""},
		"unknown status":  {status("compacting", later), "s1", ""},
		"another session": {status(Idle, later), "s2", ""},
		"no session":      {status(Idle, later), "", ""},
		"not later":       {status(Busy, last.UnixMilli()), "s1", ""},
		"before":          {status(Idle, last.Add(-time.Second).UnixMilli()), "s1", ""},
		"no time":         {status(Idle, 0), "s1", ""},
	} {
		if got := c.s.Says(c.session, last); got != c.want {
			t.Errorf("%s: says %q, want %q", name, got, c.want)
		}
	}
}

// claudeStart is the start of the process pid as Claude Code 2.1.332 writes
// its own: /proc's start time on Linux, which tmag's process table reads
// too, and elsewhere ps's lstart in the C locale and UTC, trimmed.
func claudeStart(t *testing.T, pid int) string {
	t.Helper()
	if runtime.GOOS == "linux" {
		return tableStart(t, pid)
	}
	return utcStart(t, pid)
}

// utcStart is the start of the process pid as Claude Code writes its own off
// Linux.
func utcStart(t *testing.T, pid int) string {
	t.Helper()
	out, err := exec.Command("sh", "-c", "LC_ALL=C TZ=UTC ps -o lstart= -p "+strconv.Itoa(pid)).Output()
	if err != nil || strings.TrimSpace(string(out)) == "" {
		t.Fatalf("ps -o lstart= -p %d: %q, %v", pid, out, err)
	}
	return strings.TrimSpace(string(out))
}

// tableStart is the start of the process pid as tmag's process table reads it.
func tableStart(t *testing.T, pid int) string {
	t.Helper()
	tb, err := proc.Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	p, ok := tb.Get(pid)
	if !ok || p.Start == "" {
		t.Fatalf("process %d is not in the process table", pid)
	}
	return p.Start
}

// A status file is its process's when the start it names is that process's
// as Claude Code reads its own, off Linux in UTC whatever zone tmag reads ps
// in, and that process still runs. The start of another process, or of one
// that exited, names no writer, nor does what cannot be read in time.
func TestWrittenByTheProcessWhoseStartClaudeCodeWrote(t *testing.T) {
	t.Setenv("TZ", "TST-8") // eight hours east of UTC, where tmag reads ps
	ctx := context.Background()
	self, start := os.Getpid(), tableStart(t, os.Getpid())
	written := func(procStart string) Status { return Status{SessionID: "s1", Status: Busy, ProcStart: procStart} }
	for name, procStart := range map[string]string{
		"as Claude Code writes it here":      claudeStart(t, self),
		"as Claude Code writes it off Linux": utcStart(t, self),
		"as tmag reads it":                   start,
	} {
		if !written(procStart).WrittenBy(ctx, self, start) {
			t.Errorf("%s (%q): not written by this process, which tmag reads as started at %q", name, procStart, start)
		}
	}
	for name, procStart := range map[string]string{
		"another process's":        claudeStart(t, 1),
		"another process's in UTC": utcStart(t, 1),
		"none":                     "",
	} {
		if written(procStart).WrittenBy(ctx, self, start) {
			t.Errorf("%s (%q): written by this process", name, procStart)
		}
	}
	child := exec.Command("sleep", "60")
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	pid := child.Process.Pid
	exited, ownStart := tableStart(t, pid), claudeStart(t, pid)
	_ = child.Process.Kill()
	_ = child.Wait()
	if written(ownStart).WrittenBy(ctx, pid, exited) {
		t.Error("written by a process that exited")
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if written(claudeStart(t, self)).WrittenBy(canceled, self, start) {
		t.Error("written by this process past the caller's context")
	}
}

// A status path that names a FIFO, directly or through a symlink, must not
// hold a reader even when no writer ever opens it: the file is opened
// non-blocking and rejected as nonregular before any read.
func TestReadDoesNotBlockOnANonregularFile(t *testing.T) {
	for name, throughLink := range map[string]bool{"fifo": false, "symlink": true} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			fifo := filepath.Join(dir, "status.fifo")
			if err := syscall.Mkfifo(fifo, 0o600); err != nil {
				t.Fatal(err)
			}
			path := fifo
			if throughLink {
				path = filepath.Join(dir, "status.json")
				if err := os.Symlink(fifo, path); err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
			defer cancel()
			done := make(chan error, 1)
			started := time.Now()
			go func() {
				_, err := Read(ctx, path)
				done <- err
			}()
			select {
			case err := <-done:
				if err == nil {
					t.Fatal("a nonregular status file was read")
				}
			case <-time.After(250 * time.Millisecond):
				// Release an open that a regression left blocked, then fail.
				if w, err := os.OpenFile(fifo, os.O_WRONLY|syscall.O_NONBLOCK, 0); err == nil {
					w.Close()
				}
				select {
				case err := <-done:
					_ = err
				case <-time.After(time.Second):
					t.Error("the reader did not return after the FIFO was released")
				}
				t.Fatalf("Read blocked on a nonregular status file for %s", time.Since(started))
			}
		})
	}
}
