package helper

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestHelperOwnsDescendantsAndRetainedPipes(t *testing.T) {
	for _, earlyExit := range []bool{false, true} {
		t.Run(map[bool]string{false: "canceled group", true: "retained pipe after exit"}[earlyExit], func(t *testing.T) {
			marker := filepath.Join(t.TempDir(), "late-mutation")
			ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
			defer cancel()
			script := `(sleep 0.5; printf late > "$TMAG_HELPER_MARKER") & wait`
			if earlyExit {
				script = `(sleep 0.5; printf late > "$TMAG_HELPER_MARKER") & exit 0`
			}
			cmd := Command(ctx, "/bin/sh", "-c", script)
			cmd.Env = append(os.Environ(), "TMAG_HELPER_MARKER="+marker)
			started := time.Now()
			_, err := cmd.Output()
			if !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("helper = %v", err)
			}
			if elapsed := time.Since(started); elapsed > 400*time.Millisecond {
				t.Fatalf("helper cleanup outlived budget: %s", elapsed)
			}
			if cmd.ProcessState == nil {
				t.Fatal("direct helper was not reaped")
			}
			// Give the descendant's attempted side effect time to occur. The
			// helper group has already been killed; this is a negative oracle.
			timer := time.NewTimer(600 * time.Millisecond)
			defer timer.Stop()
			<-timer.C
			if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("descendant mutated after return: %v", err)
			}
		})
	}
}

// A caller that cancels gets context.Canceled. Its context ends those
// derived from it in no fixed order, so the cut may end the copy of a pipe
// a descendant keeps before the group's context ends: the likelier, the more
// contexts derive from the caller's.
func TestHelperFailsWithTheCallersCancellation(t *testing.T) {
	for range 40 {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		others := make([]context.CancelFunc, 5000)
		for i := range others {
			_, others[i] = context.WithCancel(ctx)
		}
		cmd := Command(ctx, "/bin/sh", "-c", "(sleep 5) & exit 0")
		var out bytes.Buffer
		cmd.Stdout = &out
		time.AfterFunc(30*time.Millisecond, cancel)
		err := cmd.Run()
		for _, end := range others {
			end()
		}
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("a canceled run failed with %v", err)
		}
	}
}

func TestAlreadyCanceledHelperDoesNotStart(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	marker := filepath.Join(t.TempDir(), "started")
	cmd := Command(ctx, "/bin/sh", "-c", `printf started > "$TMAG_HELPER_MARKER"`)
	cmd.Env = append(os.Environ(), "TMAG_HELPER_MARKER="+marker)
	if err := cmd.Run(); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("canceled helper started: %v", err)
	}
}

// lateWriter waits before its first write, as a copy the scheduler runs late
// does. Its buffer is a field, so that a copy writes through Write.
type lateWriter struct {
	late time.Duration
	once sync.Once
	buf  bytes.Buffer
}

func (w *lateWriter) Write(p []byte) (int, error) {
	w.once.Do(func() { time.Sleep(w.late) })
	return w.buf.Write(p)
}

// A command that exits 0 succeeds once what it wrote is read to its end,
// however late the copy runs within the deadline.
func TestHelperReadsALateCopyToItsEnd(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out := &lateWriter{late: 3 * Drain}
	cmd := Command(ctx, "/bin/sh", "-c", "printf hello")
	cmd.Stdout = out
	if err := cmd.Run(); err != nil || out.buf.String() != "hello" {
		t.Fatalf("late copy read %q: %v", out.buf.String(), err)
	}
}

// What a descendant still writes after the command exited is its output
// too, read to the end of the pipe within the deadline.
func TestHelperReadsWhatADescendantWritesAfterTheExit(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := Command(ctx, "/bin/sh", "-c", "printf early; (sleep 0.2; printf late) &").Output()
	if err != nil || string(out) != "earlylate" {
		t.Fatalf("read %q: %v", out, err)
	}
}

// Input the command never reads is no failure: it read what it wanted.
func TestHelperGivesInputTheCommandNeverReads(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := Command(ctx, "/bin/sh", "-c", "exit 0")
	cmd.Stdin = bytes.NewReader(make([]byte, 4<<20))
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
}

// One writer for both outputs gets both, as the command wrote them.
func TestHelperGivesOneWriterBothOutputs(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	var out bytes.Buffer
	cmd := Command(ctx, "/bin/sh", "-c", "printf out; printf err >&2; printf out")
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Run(); err != nil || out.String() != "outerrout" {
		t.Fatalf("read %q: %v", out.String(), err)
	}
}

// failingWriter fails every write.
type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("gone") }

// A writer that fails ends its pipe: the command fails to write to it,
// rather than wait on a full pipe until its deadline.
func TestHelperEndsAPipeWhoseWriterFailed(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := Command(ctx, "yes")
	cmd.Stdout = failingWriter{}
	if err := cmd.Run(); err == nil || errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a command whose writer failed returned %v", err)
	}
}

// Run leaves no descriptor open: each copy closes Run's end of its pipe, and
// Run the command's.
func TestHelperLeavesNoDescriptorOpen(t *testing.T) {
	open := func() int {
		fds, err := os.ReadDir("/dev/fd")
		if err != nil {
			t.Fatal(err)
		}
		return len(fds)
	}
	run := func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		cmd := Command(ctx, "/bin/sh", "-c", "cat; printf err >&2")
		cmd.Stdin = strings.NewReader("in")
		var stderr strings.Builder
		cmd.Stderr = &stderr
		if out, err := cmd.Output(); err != nil || string(out) != "in" || stderr.String() != "err" {
			t.Fatalf("read %q and %q: %v", out, stderr.String(), err)
		}
	}
	run() // opens what Go's poller keeps open
	// No collection, so that no finalizer closes a file a run left open.
	defer debug.SetGCPercent(debug.SetGCPercent(-1))
	before := open()
	for range 10 {
		run()
	}
	if after := open(); after > before {
		t.Fatalf("%d descriptors open after the runs, %d before", after, before)
	}
}

// What left the group lies beyond the group's kill: a descendant of
// another session that keeps a pipe is cut from it at the caller's
// deadline, and a command that left its group for another is killed there.
func TestHelperEndsWhatLeftItsGroupAtTheDeadline(t *testing.T) {
	switch os.Getenv("TMAG_HELPER_LEAVE") {
	case "descendant":
		// Started by the test as the command: a process of a session of its
		// own keeps the output, and the command exits.
		kept := exec.Command("sleep", "10")
		kept.Stdout = os.Stdout
		kept.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if kept.Start() != nil {
			os.Exit(1)
		}
		fmt.Fprint(os.Stderr, kept.Process.Pid)
		os.Exit(0)
	case "command":
		// Started by the test as the command: it joins the test's group, and
		// stays.
		pgid, err := syscall.Getpgid(os.Getppid())
		if err != nil || syscall.Setpgid(0, pgid) != nil {
			os.Exit(1)
		}
		time.Sleep(10 * time.Second)
		os.Exit(0)
	}
	run := func(leave string) (cmd *Cmd, said string, late time.Duration, err error) {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		deadline, _ := ctx.Deadline()
		cmd = Command(ctx, os.Args[0], "-test.run=^TestHelperEndsWhatLeftItsGroupAtTheDeadline$")
		cmd.Env = append(os.Environ(), "TMAG_HELPER_LEAVE="+leave, "GORACE="+os.Getenv("GORACE")+" atexit_sleep_ms=0")
		var stderr strings.Builder
		cmd.Stderr = &stderr
		_, err = cmd.Output()
		return cmd, stderr.String(), time.Since(deadline), err
	}
	t.Run("descendant", func(t *testing.T) {
		_, said, late, err := run("descendant")
		pid, _ := strconv.Atoi(said)
		if pid <= 0 {
			t.Fatalf("the command left no process: %q", said)
		}
		defer func() { _ = syscall.Kill(pid, syscall.SIGKILL) }()
		if syscall.Kill(pid, 0) != nil {
			t.Fatal("the process that left the group did not outlive it")
		}
		if !errors.Is(err, context.DeadlineExceeded) || late < 0 || late > time.Second {
			t.Fatalf("returned %s after the deadline: %v", late, err)
		}
	})
	t.Run("command", func(t *testing.T) {
		cmd, _, late, err := run("command")
		if !errors.Is(err, context.DeadlineExceeded) || late > time.Second {
			t.Fatalf("returned %s after the deadline: %v", late, err)
		}
		if ws, ok := cmd.ProcessState.Sys().(syscall.WaitStatus); !ok || !ws.Signaled() {
			t.Fatalf("the command was not killed: %v", cmd.ProcessState)
		}
	})
}
