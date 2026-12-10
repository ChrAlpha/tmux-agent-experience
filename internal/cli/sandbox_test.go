package cli

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/sockettest"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// A command refuses when the tmux server its $TMUX socket reaches runs as a
// pid its process table does not show running tmux, and only then. $TMUX's
// own pid shown running tmux passes without a word to the server; a $TMUX
// that outlived its server passes on the word of the server its socket
// reaches now; a server that does not answer refuses nothing.
func TestSameTableNeedsItsTmuxServerShown(t *testing.T) {
	table := proc.NewTable([]proc.Process{
		{PID: 1, Comm: "init"},
		{PID: 40, PPID: 1, Comm: "tmux: server"}, // as Linux names it
		{PID: 41, PPID: 1, Comm: "tmux"},         // as ps names it elsewhere
		{PID: 42, PPID: 40, Comm: "zsh"},
	})
	find := func(_ context.Context, pid int) (proc.Process, bool, error) {
		p, ok := table.Get(pid)
		return p, ok, nil
	}
	const sock = "/tmp/tmux-1000/default"
	ctx := context.Background()
	for _, c := range []struct {
		what    string
		env     string
		answer  int // the pid the server answers, 0 for none
		asked   bool
		refused bool
	}{
		{"$TMUX's pid runs tmux", sock + ",40,0", 4242, false, false},
		{"$TMUX's pid runs tmux, as ps names it", sock + ",41,3", 4242, false, false},
		{"a sandbox's table shows neither", sock + ",4242,0", 4242, true, true},
		{"a sandbox's pid 1 is its helper", sock + ",1,0", 4242, true, true},
		{"the server runs no tmux here", sock + ",42,0", 42, true, true},
		{"a stale $TMUX's pid is gone", sock + ",4242,0", 40, true, false},
		{"a stale $TMUX's pid runs another program", sock + ",42,0", 41, true, false},
		{"no server answers", sock + ",4242,0", 0, true, false},
		{"$TMUX names no pid", sock, 4242, true, true},
		{"no $TMUX", "", 4242, false, false},
	} {
		asked := false
		ask := func(s tmux.Server, _ context.Context) (int, error) {
			asked = true
			if s.Socket != tmux.SocketFromEnv(sock) {
				t.Errorf("%s: asked the server at %s", c.what, s.Socket)
			}
			if c.answer == 0 {
				return 0, errors.New("no server running on " + s.Socket)
			}
			return c.answer, nil
		}
		err := sameTable(ctx, c.env, find, ask)
		var e elsewhere
		if asked != c.asked || c.refused != errors.As(err, &e) ||
			c.refused && (e.server != c.answer || e.socket != tmux.SocketFromEnv(sock)) {
			t.Errorf("%s (TMUX=%q): asked %v, %v; want asked %v, refused %v", c.what, c.env, asked, err, c.asked, c.refused)
		}
	}
	unread := func(context.Context, int) (proc.Process, bool, error) {
		return proc.Process{}, false, errors.New("ps failed")
	}
	answers := func(tmux.Server, context.Context) (int, error) { return 4242, nil }
	if err := sameTable(ctx, sock+",4242,0", unread, answers); err != nil {
		t.Errorf("a table that could not be read refused: %v", err)
	}
	if err := sameTable(ctx, "", func(context.Context, int) (proc.Process, bool, error) {
		t.Error("read the process table without $TMUX")
		return proc.Process{}, false, nil
	}, answers); err != nil {
		t.Errorf("refused without $TMUX: %v", err)
	}
}

// tmag refuses every command that reads its state or identifies its caller
// when its process table does not show the tmux server its $TMUX socket
// reaches, saying why and what to do next; help, version and the hooks run
// as before, and so does every command when the table shows the server, when
// no server answers, or without $TMUX.
func TestMainRefusesOutsideItsTmuxServersTable(t *testing.T) {
	if args := os.Getenv("TMAG_MAIN_TEST_ARGS"); args != "" {
		os.Exit(Main(strings.Fields(args)))
	}
	if os.Getenv("TMAG_MAIN_TEST_TMUX") != "" {
		time.Sleep(time.Minute) // a process the table shows running tmux
		return
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := sockettest.Dir(t)
	sock := filepath.Join(dir, "tmux", "default")
	run := func(tmuxEnv string, env []string, args string) (code int, stdout, stderr string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, exe, "-test.run=^TestMainRefusesOutsideItsTmuxServersTable$")
		cmd.Env = append(os.Environ(), "TMAG_MAIN_TEST_ARGS="+args, "TMUX="+tmuxEnv, "TMUX_PANE=",
			"TMUX_TMPDIR="+filepath.Join(dir, "tmux"), "TMAG_STATE_DIR="+filepath.Join(dir, "state"),
			"TMAG_AUTH_DIR="+filepath.Join(dir, "auth"))
		cmd.Env = append(cmd.Env, env...)
		var out, errOut bytes.Buffer
		cmd.Stdout, cmd.Stderr = &out, &errOut
		err := cmd.Run()
		var exit *exec.ExitError
		if err != nil && !errors.As(err, &exit) {
			t.Fatalf("tmag %s: %v", args, err)
		}
		return cmd.ProcessState.ExitCode(), out.String(), errOut.String()
	}

	// A server outside this process table, as one a sandbox's tmux client
	// reaches through the socket, answers a pid this table does not show
	// running tmux: this test's own, which runs, or one no process has.
	fake := t.TempDir()
	if err := os.WriteFile(filepath.Join(fake, "tmux"), []byte("#!/bin/sh\necho \"$FAKE_TMUX_PID\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	env := sock + ",1073741824,0"
	for _, pid := range []int{os.Getpid(), 1 << 30} {
		outside := []string{"PATH=" + fake + string(os.PathListSeparator) + os.Getenv("PATH"), "FAKE_TMUX_PID=" + strconv.Itoa(pid)}
		for _, args := range []string{"list --json", "send abcd hello", "keys abcd --screen x Enter", "wait abcd --timeout 1s", "auth list", "notify"} {
			cmd := strings.Fields(args)[0]
			want := "tmag " + cmd + ": the tmux server at " + tmux.SocketFromEnv(env) + " runs as pid " + strconv.Itoa(pid) +
				", which this process table does not show running tmux: " +
				"tmag runs in another process table than its tmux server, a sandbox's say, where it can prove neither an agent nor the person\n" +
				"next: nothing was done: run the same tmag " + cmd + " outside the sandbox, in the process table its tmux server runs in\n"
			if code, stdout, stderr := run(env, outside, args); code != ExitError || stdout != "" || stderr != want {
				t.Errorf("tmag %s, its server answering pid %d: exit %d, stdout %q, stderr %q", args, pid, code, stdout, stderr)
			}
		}
		for _, args := range []string{"version", "--version", "help", "hook claude", "answer-hook claude"} {
			if code, _, stderr := run(env, outside, args); code != ExitOK || strings.Contains(stderr, "process table") {
				t.Errorf("tmag %s, its server answering pid %d: exit %d, stderr %q", args, pid, code, stderr)
			}
		}
	}

	link := filepath.Join(t.TempDir(), "tmux")
	if err := os.Symlink(exe, link); err != nil {
		t.Fatal(err)
	}
	server := exec.Command(link, "-test.run=^TestMainRefusesOutsideItsTmuxServersTable$")
	server.Env = append(os.Environ(), "TMAG_MAIN_TEST_TMUX=1")
	if err := server.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = server.Process.Kill(); _ = server.Wait() }()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if p, ok, _ := proc.Find(context.Background(), server.Process.Pid); ok && p.Tmux() {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the process table never showed the child running tmux")
		}
	}
	// $TMUX's pid shown running tmux; a pid no process has, with no server
	// on the socket to answer; no $TMUX.
	for _, env := range []string{sock + "," + strconv.Itoa(server.Process.Pid) + ",0", sock + ",1073741824,0", ""} {
		if code, stdout, stderr := run(env, nil, "list --json"); code != ExitOK || !strings.Contains(stdout, `"sessions":[]`) || stderr != "" {
			t.Errorf("tmag list --json with TMUX=%q: exit %d, stdout %q, stderr %q", env, code, stdout, stderr)
		}
	}
}
