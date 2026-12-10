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
// reaches now; a server that does not answer, as where no tmux runs, leaves
// the pid $TMUX names, and with none named refuses nothing.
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
	answered := func(pid int) elsewhere { return elsewhere{socket: tmux.SocketFromEnv(sock), server: pid} }
	named := func(pid int) elsewhere { return elsewhere{server: pid} }
	ctx := context.Background()
	for _, c := range []struct {
		what   string
		env    string
		answer int // the pid the server answers, 0 for none
		asked  bool
		want   elsewhere // the refusal, or none
	}{
		{"$TMUX's pid runs tmux", sock + ",40,0", 4242, false, elsewhere{}},
		{"$TMUX's pid runs tmux, as ps names it", sock + ",41,3", 4242, false, elsewhere{}},
		{"a sandbox's table shows neither", sock + ",4242,0", 4242, true, answered(4242)},
		{"a sandbox's pid 1 is its helper", sock + ",1,0", 4242, true, answered(4242)},
		{"the server runs no tmux here", sock + ",42,0", 42, true, answered(42)},
		{"a stale $TMUX's pid is gone", sock + ",4242,0", 40, true, elsewhere{}},
		{"a stale $TMUX's pid runs another program", sock + ",42,0", 41, true, elsewhere{}},
		{"no server answers, as in a sandbox without tmux", sock + ",4242,0", 0, true, named(4242)},
		{"no server answers, and $TMUX's pid runs another program", sock + ",42,0", 0, true, named(42)},
		{"no server answers, and $TMUX names no pid", sock, 0, true, elsewhere{}},
		{"$TMUX names no pid", sock, 4242, true, answered(4242)},
		{"no $TMUX", "", 4242, false, elsewhere{}},
	} {
		asked := false
		ask := func(s tmux.Server, _ context.Context) (int, error) {
			asked = true
			if s.Socket != tmux.SocketFromEnv(sock) {
				t.Errorf("%s: asked the server at %s", c.what, s.Socket)
			}
			if c.answer == 0 {
				return 0, errors.New(`exec: "tmux": executable file not found in $PATH`)
			}
			return c.answer, nil
		}
		err := sameTable(ctx, c.env, find, ask)
		var got elsewhere
		if asked != c.asked || (err == nil) != (c.want == elsewhere{}) || err != nil && (!errors.As(err, &got) || got != c.want) {
			t.Errorf("%s (TMUX=%q): asked %v, %v; want asked %v, refusal %+v", c.what, c.env, asked, err, c.asked, c.want)
		}
	}
	unread := func(context.Context, int) (proc.Process, bool, error) {
		return proc.Process{}, false, errors.New("ps failed")
	}
	answers := func(tmux.Server, context.Context) (int, error) { return 4242, nil }
	silent := func(tmux.Server, context.Context) (int, error) { return 0, errors.New("no server") }
	for _, ask := range []func(tmux.Server, context.Context) (int, error){answers, silent} {
		if err := sameTable(ctx, sock+",4242,0", unread, ask); err != nil {
			t.Errorf("a table that could not be read refused: %v", err)
		}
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
// reaches, or else the one $TMUX names, saying why and what to do next;
// help, version and the hooks run as before, and so does every command when
// the table shows the server, when no pid names it, or without $TMUX.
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
	// Where no server answers, on a socket none listens on or without tmux
	// on PATH, as in Antigravity CLI's sandbox, the pid $TMUX names, which
	// no process has, is the server's.
	fake := t.TempDir()
	if err := os.WriteFile(filepath.Join(fake, "tmux"), []byte("#!/bin/sh\necho \"$FAKE_TMUX_PID\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	env := sock + ",1073741824,0"
	// Without tmux on PATH ps stays, which reads the table off Linux.
	bare := t.TempDir()
	if ps, err := exec.LookPath("ps"); err == nil {
		if err := os.Symlink(ps, filepath.Join(bare, "ps")); err != nil {
			t.Fatal(err)
		}
	}
	answering := func(pid int) []string {
		return []string{"PATH=" + fake + string(os.PathListSeparator) + os.Getenv("PATH"), "FAKE_TMUX_PID=" + strconv.Itoa(pid)}
	}
	for _, c := range []struct {
		what   string
		env    []string
		server string
	}{
		{"its server answering this test's pid", answering(os.Getpid()), "the tmux server at " + tmux.SocketFromEnv(env) + " runs as pid " + strconv.Itoa(os.Getpid())},
		{"its server answering a pid no process has", answering(1 << 30), "the tmux server at " + tmux.SocketFromEnv(env) + " runs as pid 1073741824"},
		{"no server on its socket", nil, "$TMUX names tmux server pid 1073741824"},
		{"no tmux on PATH", []string{"PATH=" + bare}, "$TMUX names tmux server pid 1073741824"},
	} {
		for _, args := range []string{"list --json", "send abcd hello", "keys abcd --screen x Enter", "wait abcd --timeout 1s", "auth list", "notify"} {
			cmd := strings.Fields(args)[0]
			want := "tmag " + cmd + ": " + c.server + ", which this process table does not show running tmux: " +
				"tmag runs in another process table than its tmux server, a sandbox's say, where it can prove neither an agent nor the person\n" +
				"next: nothing was done: run the same tmag " + cmd + " outside the sandbox, in the process table its tmux server runs in\n"
			if code, stdout, stderr := run(env, c.env, args); code != ExitError || stdout != "" || stderr != want {
				t.Errorf("tmag %s, %s: exit %d, stdout %q, stderr %q", args, c.what, code, stdout, stderr)
			}
		}
		for _, args := range []string{"version", "--version", "help", "hook claude", "answer-hook claude"} {
			if code, _, stderr := run(env, c.env, args); code != ExitOK || strings.Contains(stderr, "process table") {
				t.Errorf("tmag %s, %s: exit %d, stderr %q", args, c.what, code, stderr)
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
	// $TMUX's pid shown running tmux; $TMUX naming no pid, with no server on
	// its socket to answer; no $TMUX.
	for _, env := range []string{sock + "," + strconv.Itoa(server.Process.Pid) + ",0", sock, ""} {
		if code, stdout, stderr := run(env, nil, "list --json"); code != ExitOK || !strings.Contains(stdout, `"sessions":[]`) || stderr != "" {
			t.Errorf("tmag list --json with TMUX=%q: exit %d, stdout %q, stderr %q", env, code, stdout, stderr)
		}
	}
}
