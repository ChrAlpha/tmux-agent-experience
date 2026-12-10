package e2e

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// An agent that runs its tools in a sandbox with a process table of its own,
// as Antigravity CLI's Auto mode does, and its hooks beside itself, shows
// its session; a tmag its tool runs in the sandbox, which there can prove
// neither the agent nor the person, does nothing and says why and what to
// do next: whether the server its $TMUX socket reaches answers for its
// pid, or, as in Antigravity CLI's sandbox, no tmux is on the tool's PATH
// to ask it and $TMUX names the pid.
func TestASandboxedToolIsRefused(t *testing.T) {
	if out, err := exec.Command("unshare", "-Urpf", "--mount-proc", "true").CombinedOutput(); err != nil {
		t.Skipf("no unprivileged user and PID namespaces here: %v %s", err, out)
	}
	h := start(t)
	sandboxed := filepath.Join(h.dir, "sandboxed-tmag")
	script := "#!/bin/sh\ncase $1 in hook|answer-hook) exec \"$REAL_TMAG\" \"$@\" ;; esac\n" +
		"exec unshare -Urpf --mount-proc env PATH=\"${SANDBOX_PATH:-$PATH}\" \"$REAL_TMAG\" \"$@\"\n"
	if err := os.WriteFile(sandboxed, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	sock, server := h.tmux("display-message", "-p", "#{socket_path}"), h.tmux("display-message", "-p", "#{pid}")
	for _, c := range []struct {
		session, path, server string
	}{
		{sidA, "", "the tmux server at " + sock + " runs as pid " + server},
		{sidB, t.TempDir(), "$TMUX names tmux server pid " + server},
	} {
		out := filepath.Join(h.dir, c.session)
		pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": c.session, "FAKE_OUT": out, "FAKE_HOOKS": "1"},
			"env", "REAL_TMAG="+filepath.Join(bin, "tmag"), "TMAG_BIN="+sandboxed, "SANDBOX_PATH="+c.path, filepath.Join(bin, "claude"))
		h.waitPane(pane, "idle", "process")
		h.tmux("send-keys", "-t", pane, "tmag send "+c.session[:8]+" hello", "Enter")
		readEventually(t, out,
			"tool 1 tmag send: "+c.server+", which this process table does not show running tmux: "+
				"tmag runs in another process table than its tmux server, a sandbox's say, where it can prove neither an agent nor the person "+
				"next: nothing was done: run the same tmag send outside the sandbox, in the process table its tmux server runs in")
		h.waitSession(c.session, "idle")
		if evs := h.eventNames(c.session); strings.Contains(evs, "Send:") {
			t.Fatalf("the refused send was delivered: %s", evs)
		}
	}
}

// A $TMUX that outlived the server that wrote it, as a process started from
// a pane keeps it after a new server took the socket, still reaches the
// server its socket names, as tmux itself does: tmag takes that server's
// word for its pid, finds it in its process table, and runs.
func TestAStaleTMUXReachesItsSocketsServer(t *testing.T) {
	h := start(t)
	pane := h.spawn(h.dir, map[string]string{"FAKE_SESSION": sidA, "FAKE_HOOKS": "1"}, filepath.Join(bin, "claude"))
	h.waitPane(pane, "idle", "process")
	sock := h.tmux("display-message", "-p", "#{socket_path}")
	// A pid no process has, as an old server's, and one another program
	// runs now: this test's own.
	for _, pid := range []string{"1073741824", strconv.Itoa(os.Getpid())} {
		t.Setenv("TMUX", sock+","+pid+",0")
		if r := h.tmag("", "list", "--json"); r.code != 0 || !strings.Contains(r.out, `"id":"`+sidA+`"`) {
			t.Fatalf("list --json with a stale $TMUX naming pid %s: %d %s", pid, r.code, r.out)
		}
	}
}
