package cli

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/session"
)

func TestDoctorReportsUnreadableRecordsContactAndIncompleteProbe(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	a := app{log: eventlog.Open(root)}
	contact := time.Unix(20, 123).UTC()
	if err := a.store().Put(context.Background(), session.Record{Agent: "claude", ID: "thread", Main: "idle", LastHookAt: contact}); err != nil {
		t.Fatal(err)
	}
	if got := a.checkRecords(ctx); got.Status != "ok" || !strings.Contains(got.Detail, contact.Format(time.RFC3339Nano)) {
		t.Fatalf("missing hook contact: %+v", got)
	}
	bad := filepath.Join(root, "sessions", "claude", "broken.json")
	if err := os.WriteFile(bad, []byte("private decoder sentinel"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := a.checkRecords(ctx); got.Status != "warn" || !strings.Contains(got.Detail, "claude/broken") || !strings.Contains(got.Detail, "decode") || strings.Contains(got.Detail, "sentinel") {
		t.Fatalf("fault not actionable/private: %+v", got)
	}
	if err := os.Remove(bad); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "hook.log"), []byte(time.Now().UTC().Format(time.RFC3339)+" notify private stderr sentinel\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := a.checkHookErrors(ctx); strings.Contains(got.Detail, "sentinel") || got.Detail != "no hook failures in the last 24h" {
		t.Fatalf("a line outside the log's format counted or escaped: %+v", got)
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if got := a.checkRecords(canceled); got.Status != "warn" || !strings.Contains(got.Detail, "incomplete") {
		t.Fatalf("cancellation became empty healthy result: %+v", got)
	}
}

// doctor counts hook.log entries per category: historical failures stay ok,
// timeouts and slow hooks warn, and a line outside the log's format counts
// for nothing and shows nowhere.
func TestDoctorCountsHookCategories(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	a := app{log: eventlog.Open(root)}
	now := time.Now().UTC().Format(time.RFC3339)
	write := func(lines ...string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, "hook.log"), []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(now + " claude failed")
	got := a.checkHookErrors(ctx)
	if got.Status != "ok" || !strings.Contains(got.Detail, "1 failed") || !strings.Contains(got.Detail, "latest: claude failed") {
		t.Fatalf("historical failure: %+v", got)
	}
	write(now+" claude timeout", now+" claude slow")
	got = a.checkHookErrors(ctx)
	if got.Status != "warn" || !strings.Contains(got.Detail, "1 timeout") || !strings.Contains(got.Detail, "1 slow") || !strings.Contains(got.Detail, "latest: claude slow") {
		t.Fatalf("timeout and slow: %+v", got)
	}
	write(now + " claude slow")
	got = a.checkHookErrors(ctx)
	if got.Status != "warn" || !strings.Contains(got.Detail, "1 slow") {
		t.Fatalf("slow alone: %+v", got)
	}
	write(now+" claude slow", now+" notify private sentinel")
	got = a.checkHookErrors(ctx)
	if got.Status != "warn" || !strings.HasPrefix(got.Detail, "1 slow in the last 24h;") || !strings.Contains(got.Detail, "latest: claude slow") || strings.Contains(got.Detail, "sentinel") {
		t.Fatalf("a line outside the log's format: %+v", got)
	}
}

// A probe ends with the host: what the host left running with the stderr a
// probe does not read holds nothing of the probe's.
func TestHostProbeEndsWithTheHost(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if out, err := run(ctx, "/bin/sh", "-c", "printf v1.0; sleep 5 >/dev/null &"); err != nil || out != "v1.0" {
		t.Fatalf("probe read %q: %v", out, err)
	}
}

func TestHostProbeContainsHangingCommandAndRetainedPipe(t *testing.T) {
	for _, script := range []string{"exec /bin/sleep 60", "/bin/sleep 60 & exit 0"} {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		started := time.Now()
		out, err := run(ctx, "/bin/sh", "-c", script)
		cancel()
		if err == nil || out != "" || time.Since(started) > time.Second {
			t.Fatalf("unbounded/partial probe: elapsed=%s err=%v", time.Since(started), err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := run(ctx, "/bin/sh", "-c", "exit 0"); !errors.Is(err, context.Canceled) {
		t.Fatal("probe lost parent cancellation", err)
	}
}

// A probe keeps at most 1 MiB of what a host prints, and refuses a host
// that printed more.
func TestHostProbeRefusesOutputPastItsBound(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if out, err := run(ctx, "/bin/sh", "-c", "head -c 1048576 /dev/zero"); err != nil || len(out) != 1<<20 {
		t.Fatalf("a probe of 1 MiB kept %d bytes: %v", len(out), err)
	}
	if out, err := run(ctx, "/bin/sh", "-c", "head -c 1048577 /dev/zero"); err == nil || out != "" {
		t.Fatalf("a probe past 1 MiB kept %d bytes: %v", len(out), err)
	}
}
