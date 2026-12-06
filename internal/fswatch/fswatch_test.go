package fswatch

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// soon is how soon the kernel's word wakes a reader: well within the
// 200ms polls it replaces.
const soon = 100 * time.Millisecond

func kernelWatches(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("the kernel tells no changes here")
	}
}

// woke waits for c and returns how long that took, failing after a second.
func woke(t *testing.T, c <-chan struct{}, what string) time.Duration {
	t.Helper()
	start := time.Now()
	select {
	case <-c:
		return time.Since(start)
	case <-time.After(time.Second):
		t.Fatalf("no wake: %s", what)
		return 0
	}
}

// quiet fails if c receives within d.
func quiet(t *testing.T, c <-chan struct{}, d time.Duration, what string) {
	t.Helper()
	select {
	case <-c:
		t.Fatalf("a wake: %s", what)
	case <-time.After(d):
	}
}

// settle lets the wakes of a change that comes as several events arrive,
// and drops them.
func settle(c <-chan struct{}) {
	time.Sleep(50 * time.Millisecond)
	select {
	case <-c:
	default:
	}
}

func appendTo(path string) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	_, err = f.WriteString("line\n")
	if closed := f.Close(); err == nil {
		err = closed
	}
	return err
}

// The watch follows a path whatever happens to the file it names: written,
// renamed away as the event log's rotation does, created anew, and renamed
// over as a session record's update is. The file renamed away is no longer
// the path's.
func TestWatchWakesForEachChangeToAPath(t *testing.T) {
	kernelWatches(t)
	dir := t.TempDir()
	path, rotated, tmp := filepath.Join(dir, "events.jsonl"), filepath.Join(dir, "events.1.jsonl"), filepath.Join(dir, ".tmp")
	w := Watch(time.Hour, path)
	defer w.Close()
	if d := woke(t, w.C, "once the watch began"); d > soon {
		t.Fatalf("the first wake took %s", d)
	}
	steps := []struct {
		name    string
		prepare func() error
		change  func() error
	}{
		{name: "created", change: func() error { return appendTo(path) }},
		{name: "written", change: func() error { return appendTo(path) }},
		{name: "renamed away", change: func() error { return os.Rename(path, rotated) }},
		{name: "created anew", change: func() error { return os.WriteFile(path, nil, 0o600) }},
		{name: "written anew", change: func() error { return appendTo(path) }},
		{
			name:    "renamed over",
			prepare: func() error { return os.WriteFile(tmp, []byte("{}"), 0o600) },
			change:  func() error { return os.Rename(tmp, path) },
		},
		{name: "written after being renamed over", change: func() error { return appendTo(path) }},
		{name: "removed", change: func() error { return os.Remove(path) }},
	}
	for _, s := range steps {
		if s.prepare != nil {
			if err := s.prepare(); err != nil {
				t.Fatal(err)
			}
		}
		settle(w.C)
		if err := s.change(); err != nil {
			t.Fatal(err)
		}
		d := woke(t, w.C, "the file was "+s.name)
		t.Logf("%s: woke after %s", s.name, d)
		if d > soon {
			t.Fatalf("%s: the wake took %s", s.name, d)
		}
		if s.name == "renamed away" {
			settle(w.C)
			if err := appendTo(rotated); err != nil {
				t.Fatal(err)
			}
			quiet(t, w.C, soon, "a file renamed away from the path was written")
		}
	}
}

// What happens to the other files of a watched path's directory wakes
// nobody: one written, as the hook log is, or one created, written, renamed
// over another and removed, as other sessions' records are.
func TestWatchWakesForNoOtherFile(t *testing.T) {
	kernelWatches(t)
	dir := t.TempDir()
	log, tmp, other := filepath.Join(dir, "hook.log"), filepath.Join(dir, ".tmp-00"), filepath.Join(dir, "s2.json")
	if err := appendTo(log); err != nil {
		t.Fatal(err)
	}
	w := Watch(time.Hour, filepath.Join(dir, "s1.json"))
	defer w.Close()
	woke(t, w.C, "once the watch began")
	for range 3 {
		if err := appendTo(log); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(tmp, []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(tmp, other); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Remove(other); err != nil {
		t.Fatal(err)
	}
	quiet(t, w.C, soon, "other files changed")
}

// A path whose directory does not exist is polled, as is every path where
// the kernel tells no changes.
func TestWatchPollsWhatTheKernelCannotWatch(t *testing.T) {
	w := Watch(10*time.Millisecond, filepath.Join(t.TempDir(), "missing", "events.jsonl"))
	defer w.Close()
	for i := range 4 {
		woke(t, w.C, "poll "+string(rune('0'+i)))
	}
}

// A watch whose directory goes away polls from then on.
func TestWatchPollsOnceItsDirectoryGoes(t *testing.T) {
	kernelWatches(t)
	dir := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	w := Watch(10*time.Millisecond, filepath.Join(dir, "events.jsonl"))
	defer w.Close()
	woke(t, w.C, "once the watch began")
	quiet(t, w.C, 5*10*time.Millisecond, "nothing changed, and the kernel watches")
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	for range 4 {
		woke(t, w.C, "the directory went away, and polls follow")
	}
}

func sleeper(t *testing.T) *exec.Cmd {
	t.Helper()
	child := exec.Command("sleep", "60")
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = child.Process.Kill()
		_ = child.Wait()
	})
	return child
}

func TestExitTellsWhenAProcessExits(t *testing.T) {
	kernelWatches(t)
	child := sleeper(t)
	c := make(chan struct{}, 1)
	Exit(t.Context(), child.Process.Pid, c)
	quiet(t, c, 50*time.Millisecond, "the process runs")
	start := time.Now()
	if err := child.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	woke(t, c, "the process exited")
	d := time.Since(start)
	t.Logf("exit: woke after %s", d)
	if d > soon {
		t.Fatalf("the wake took %s", d)
	}
}

// A process that exited before Exit began is told of at once: one its
// parent has yet to reap, which Linux's pidfd shows exited, and one it
// reaped.
func TestExitTellsAnExitBeforeIt(t *testing.T) {
	kernelWatches(t)
	child := sleeper(t)
	if err := child.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "linux" {
		time.Sleep(50 * time.Millisecond) // a zombie by now
		c := make(chan struct{}, 1)
		Exit(t.Context(), child.Process.Pid, c)
		if d := woke(t, c, "the process exited unreaped"); d > soon {
			t.Fatalf("the wake took %s", d)
		}
	}
	_ = child.Wait()
	c := make(chan struct{}, 1)
	Exit(t.Context(), child.Process.Pid, c)
	if d := woke(t, c, "the process exited and was reaped"); d > soon {
		t.Fatalf("the wake took %s", d)
	}
}

func openFiles(t *testing.T) int {
	t.Helper()
	entries, err := os.ReadDir("/dev/fd")
	if err != nil {
		t.Skipf("no /dev/fd to count descriptors: %v", err)
	}
	return len(entries)
}

// baseline counts the goroutines and descriptors there are, once the
// runtime's poller, which stays, has started.
func baseline(t *testing.T) (goroutines, files int) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	r.Close()
	w.Close()
	return runtime.NumGoroutine(), openFiles(t)
}

// A closed Watcher, and an Exit whose context ended, leave no goroutine
// and no descriptor behind, whether they watched or polled.
func TestCloseReleasesWhatItHolds(t *testing.T) {
	dir := t.TempDir()
	child := sleeper(t)
	goroutines, files := baseline(t)
	ctx, cancel := context.WithCancel(context.Background())
	for range 10 {
		kernel := Watch(time.Millisecond, filepath.Join(dir, "events.jsonl"))
		polled := Watch(time.Millisecond, filepath.Join(dir, "missing", "events.jsonl"))
		Exit(ctx, child.Process.Pid, make(chan struct{}, 1))
		<-kernel.C
		<-polled.C
		kernel.Close()
		polled.Close()
	}
	cancel()
	deadline := time.Now().Add(2 * time.Second)
	for {
		g, f := runtime.NumGoroutine(), openFiles(t)
		if g <= goroutines && f <= files {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("left %d goroutines and %d descriptors behind", g-goroutines, f-files)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
