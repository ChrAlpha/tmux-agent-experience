package proc

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestAgentKind(t *testing.T) {
	for _, c := range []struct {
		comm, args, want string
	}{
		{"claude", "claude --resume", Claude},
		{"node", "node /opt/homebrew/bin/claude", Claude},
		{"node", "node /usr/local/bin/claude --model haiku", Claude},
		{"node", "node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", Claude},
		{"node", "node /home/me/claudette/index.js", ""},
		// Node 26 names its process node-MainThread.
		{"node-MainThread", "node /usr/local/bin/claude --model haiku", Claude},
		{"MainThread", "/opt/node/bin/node /usr/local/bin/claude", Claude},
		{"codex", "codex", Codex},
		{"codex", "codex resume --last", Codex},
		{"node", "node /usr/lib/node_modules/@openai/codex/bin/codex.js", Codex},
		{"codex", "codex app-server --listen unix:// --managed-daemon", ""},
		{"codex", "codex app-server daemon pid-update-loop", ""},
		{"codex-code-mode", "/x/codex-code-mode-host", ""},
		{"node", "node /usr/lib/node_modules/@openai/codex/bin/codex.js app-server", ""},
		// Root options and their values may precede the subcommand.
		{"codex", "codex -c model=example app-server --managed-daemon", ""},
		{"codex", "codex --config=model=example --enable foo -m o3 app-server", ""},
		{"codex", "codex -C /work --yolo exec-server", ""},
		{"codex", "codex -c model=example resume --last", Codex},
		{"codex", "codex -m app-server", Codex}, // a model value, not a subcommand
		// Claude Code 2.1.317's background supervisor and its session hosts.
		{"claude", "/home/me/.local/bin/claude daemon run --origin transient", ""},
		{"claude", "claude bg-pty-host --bg-pty-host /tmp/cc-daemon-1000/x/pty/1.sock 200 50 --", ""},
		{"claude", "claude bg-spare --bg-spare /tmp/cc-daemon-1000/x/spare/1.claim.sock", ""},
		{"claude", "claude attach 21352afc", Claude},
		{"claude", "claude agents", Claude},
		{"2.1.317", "/home/me/.local/share/claude/versions/2.1.317 --session-id s1", ""},
		// Claude Code's npm package runs its native executable as claude.exe.
		{"claude.exe", "/home/me/.local/share/pnpm/global/5/node_modules/@anthropic-ai/claude-code/bin/claude.exe --model haiku", Claude},
		{"claude.exe", "claude.exe", Claude},
		{"claude.exe", "/home/me/.local/share/pnpm/global/5/node_modules/@anthropic-ai/claude-code/bin/claude.exe --session-id s1", Claude},
		{"claude.exe", "/home/me/.local/share/pnpm/global/5/node_modules/@anthropic-ai/claude-code/bin/claude.exe daemon run --origin transient", ""},
		{"claude.exe", "/home/me/.local/share/pnpm/global/5/node_modules/@anthropic-ai/claude-code/bin/claude.exe bg-pty-host --bg-pty-host /tmp/p.sock 200 50 --", ""},
		{"claude.exe", "/home/me/.local/share/pnpm/global/5/node_modules/@anthropic-ai/claude-code/bin/claude.exe bg-spare --bg-spare /tmp/c.sock", ""},
		{"claudette", "claudette", ""},
		// Pi 1.5 renames its process, command line included; before it
		// does, node runs its package's script.
		{"pi", "pi", Pi},
		{"node", "node /home/me/.local/share/pnpm/global/v11/x/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js", Pi},
		{"pi-rpc", "pi-rpc", ""},
		// oh-my-pi 18.18 names its process omp on Linux, from its compiled
		// binary or from bun; ps shows the command it was started as.
		{"omp", "/home/me/.local/bin/omp --model fake/fake", OMP},
		{"omp", "/tmp/omp-linux-x64 --no-session", OMP},
		{"bun", "bun /home/me/.bun/bin/omp", OMP},
		{"bun", "bun /home/me/.bun/install/global/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js", OMP},
		// Installing them is no agent.
		{"bun", "bun install -g @oh-my-pi/pi-coding-agent", ""},
		{"node", "node /usr/bin/npm install -g @earendil-works/pi-coding-agent", ""},
		{"omp", "/home/me/.local/bin/omp --mode rpc", ""},
		{"omp", "/home/me/.local/bin/omp --mode=rpc-ui", ""},
		{"omp", "/home/me/.local/bin/omp acp", ""},
		{"omp", "/home/me/.local/bin/omp --mode json -p hello", OMP},
		{"omp", "/home/me/.local/bin/omp __omp_worker_daemon_broker", ""},
		// Antigravity CLI 1.5 runs its antigravity binary through the agy
		// link, under that name; antigravity alone also names the IDE's
		// launcher, and its command sandbox helper is exe.
		{"agy", "/home/me/.local/share/mise/installs/antigravity-cli/latest/agy", Agy},
		{"agy", "agy --conversation=f4d86692-d8cd-415a-8346-d5a98abb80d7", Agy},
		{"agy", "agy -i hello", Agy},
		{"agy", "agy --prompt-interactive=hello", Agy},
		{"agy", "agy -- -p", Agy},
		// A first prompt's words are no options, though ps splits them.
		{"agy", "agy -i Explain -p in grep", Agy},
		{"agy", "agy --prompt-interactive=use --print here", Agy},
		{"agy", "agy -p hello", ""},
		{"agy", "agy --model flash --print=hello", ""},
		{"agy", "agy -prompt hello", ""},
		{"agy", "agy acp", ""},
		{"antigravity", "/opt/antigravity/antigravity .", ""},
		{"exe", "/home/me/.local/share/mise/installs/antigravity-cli/1.5.25/antigravity", ""},
		{"zsh", "-zsh", ""},
	} {
		if got := AgentKind(Process{Comm: c.comm, Args: c.args}); got != c.want {
			t.Errorf("AgentKind(%q, %q) = %q, want %q", c.comm, c.args, got, c.want)
		}
	}
	// Where the platform keeps arguments whole, a first prompt is one.
	for argv, want := range map[string]string{"-i|-p": Agy, "--prompt-interactive|--print": Agy, "-p|-i": ""} {
		p := Process{Comm: "agy", Argv: append([]string{"agy"}, strings.Split(argv, "|")...)}
		if got := AgentKind(p); got != want {
			t.Errorf("AgentKind(agy %q) = %q, want %q", p.Argv[1:], got, want)
		}
	}
}

// An interpreter runs the program its script is: what the script is given
// after it, a task naming an agent or one of its services among them, names
// no program.
func TestAPromptNamesNoProgram(t *testing.T) {
	for _, c := range []struct {
		comm, args, agent, service string
	}{
		{"node-MainThread", "node /home/me/sandpiper review the claude-code adapter", "", ""},
		{"node", "node /home/me/sandpiper explain the claude-code daemon", "", ""},
		{"node", "node /home/me/sandpiper ask @openai/codex app-server", "", ""},
		{"node", "node /home/me/tool.js /usr/local/bin/claude", "", ""},
		{"bun", "bun /home/me/tool.ts read @oh-my-pi/pi-coding-agent/dist/ and /x/omp", "", ""},
		{"vim", "vim codex app-server", "", ""},
		// Options before the script, and bun's run, are the interpreter's,
		// and an option's value may come between them.
		{"node", "node --no-warnings /usr/local/bin/claude --model haiku", Claude, ""},
		{"bun", "bun run /home/me/.bun/bin/omp", OMP, ""},
		{"node", "node --require /home/me/preload.cjs /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", Claude, ""},
		{"node", "node -r preload.cjs -r ./trace.cjs /usr/local/bin/claude --model haiku", Claude, ""},
		{"node", "node --require preload.cjs /usr/lib/node_modules/@openai/codex/bin/codex.js app-server", "", Codex},
		{"node", "node --require preload.cjs /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js daemon run", "", Claude},
		{"bun", "bun --preload ./p.ts /home/me/.bun/bin/omp", OMP, ""},
		// The script, whatever came before it, ends the search: an option
		// tmag does not list takes no value.
		{"node", "node --inspect /home/me/sandpiper claude-code", "", ""},
		{"node", "node -r preload.cjs /home/me/sandpiper /usr/local/bin/claude", "", ""},
		{"node", "node --no-warnings /home/me/lapwing.cjs /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", "", ""},
		{"node", "node --title x /usr/local/bin/claude", "", ""},
		{"node", "node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js daemon run", "", Claude},
		{"node", "node /usr/lib/node_modules/@openai/codex/bin/codex.js app-server", "", Codex},
	} {
		p := Process{Comm: c.comm, Args: c.args}
		if got := AgentKind(p); got != c.agent {
			t.Errorf("AgentKind(%q) = %q, want %q", c.args, got, c.agent)
		}
		if got := ServiceKind(p); got != c.service {
			t.Errorf("ServiceKind(%q) = %q, want %q", c.args, got, c.service)
		}
	}
}

// Pi's, oh-my-pi's and Antigravity CLI's modes that serve another program
// host sessions no person types into; their helper processes host none.
func TestTerminalAgentServices(t *testing.T) {
	for _, c := range []struct {
		comm, args, want string
	}{
		{"pi-rpc", "pi-rpc", Pi},
		{"pi", "pi", ""},
		{"omp", "/home/me/.local/bin/omp --mode rpc", OMP},
		{"omp", "/home/me/.local/bin/omp acp", OMP},
		{"omp", "/home/me/.local/bin/omp", ""},
		{"omp", "/home/me/.local/bin/omp __omp_worker_lsp_mux", ""},
		{"omp", "/home/me/.local/bin/omp explain acp", ""},
		{"agy", "agy -p hello", Agy},
		{"agy", "agy --print hello", Agy},
		{"agy", "agy acp", Agy},
		{"agy", "agy", ""},
		{"agy", "agy -i acp", ""},
	} {
		if got := ServiceKind(Process{Comm: c.comm, Args: c.args}); got != c.want {
			t.Errorf("ServiceKind(%q, %q) = %q, want %q", c.comm, c.args, got, c.want)
		}
	}
	if !IsAgent(Pi) || !IsAgent(OMP) || IsAgent("node") || IsAgent("") {
		t.Error("IsAgent does not name exactly the agent kinds")
	}
}

func TestHostOf(t *testing.T) {
	pt := NewTable([]Process{
		{PID: 1, Comm: "init"},
		// An interactive Claude Code in a pane.
		{PID: 10, PPID: 1, Comm: "zsh", Args: "-zsh"},
		{PID: 11, PPID: 10, Comm: "claude", Args: "claude"},
		{PID: 12, PPID: 11, Comm: "sh", Args: "sh -c tmag hook claude"},
		{PID: 13, PPID: 12, Comm: "tmag", Args: "tmag hook claude"},
		// A background session under the supervisor.
		{PID: 20, PPID: 1, Comm: "claude", Args: "claude daemon run --origin transient"},
		{PID: 21, PPID: 20, Comm: "claude", Args: "claude bg-pty-host --bg-pty-host /tmp/x.sock 200 50 --"},
		{PID: 22, PPID: 21, Comm: "2.1.317", Args: "/v/2.1.317 --session-id s2"},
		{PID: 23, PPID: 22, Comm: "tmag", Args: "tmag hook claude"},
		// A Codex thread in the shared daemon.
		{PID: 30, PPID: 1, Comm: "codex", Args: "codex app-server --listen unix:// --managed-daemon"},
		{PID: 31, PPID: 30, Comm: "sh", Args: "/bin/zsh -lc tmag hook codex"},
		// Pi's extension runs the hook; oh-my-pi's in RPC mode, for an editor.
		{PID: 40, PPID: 10, Comm: "pi", Args: "pi"},
		{PID: 41, PPID: 40, Comm: "tmag", Args: "tmag hook pi"},
		{PID: 50, PPID: 1, Comm: "omp", Args: "/usr/local/bin/omp --mode rpc"},
		{PID: 51, PPID: 50, Comm: "tmag", Args: "tmag hook omp"},
	})
	for _, c := range []struct {
		pid  int
		host int
		kind string
		role Role
	}{
		{13, 11, Claude, Terminal},
		{23, 21, Claude, Service},
		{31, 30, Codex, Service},
		{41, 40, Pi, Terminal},
		{51, 50, OMP, Service},
	} {
		h, ok := pt.HostOf(c.pid)
		if !ok || h.Process.PID != c.host || h.Kind != c.kind || h.Role != c.role {
			t.Errorf("HostOf(%d) = %+v, %v", c.pid, h, ok)
		}
	}
	if _, ok := pt.HostOf(10); ok {
		t.Error("a shell has a host")
	}
}

// The chains probe 2 recorded: an interactive client, a background worker
// under its pty host and daemon, and the spare branch. A worker's own argv
// looks like a client's, so HostOf must keep the session on the pty host.
func TestClaudeExeProbeChains(t *testing.T) {
	exe := "/home/me/.local/share/pnpm/store/v11/links/@anthropic-ai/claude-code/2.1.319/x/node_modules/@anthropic-ai/claude-code/bin/claude.exe"
	pt := NewTable([]Process{
		{PID: 1, PPID: 0, Comm: "docker-init"},
		{PID: 10, PPID: 1, Comm: "tmux: server", Args: "tmux -L probe new-session -d -s probe"},
		// Interactive: hook -> sh -> the client, under the tmux server.
		{PID: 11, PPID: 10, Comm: "claude.exe", Argv: []string{exe, "--plugin-dir", "/p", "--permission-mode", "default", "--model", "haiku", "--name", "probe2-interactive"}, Start: "s11"},
		{PID: 12, PPID: 11, Comm: "sh", Args: "/bin/sh -c python3 hook.py", Start: "s12"},
		{PID: 13, PPID: 12, Comm: "python3", Args: "python3 hook.py", Start: "s13"},
		// Background: daemon -> pty host -> worker -> hook. The pty host titles
		// itself as one argv string and carries the worker's whole command after
		// its own flags.
		{PID: 20, PPID: 1, Comm: "claude.exe", Argv: []string{exe, "daemon", "run", "--origin", "transient", "--spawned-by", "{}"}, Start: "s20"},
		{PID: 21, PPID: 20, Comm: "claude.exe", Argv: []string{"claude bg-pty-host", "--bg-pty-host", "/tmp/cc-daemon-1000/a3751f26/pty/5e446214.sock", "200", "50", "--", exe, "--session-id", "5e446214-f00b-4988-b22a-70caaa23273d", "--name", "probe2-background"}, Start: "s21"},
		{PID: 22, PPID: 21, Comm: "claude.exe", Argv: []string{exe, "--session-id", "5e446214-f00b-4988-b22a-70caaa23273d", "--name", "probe2-background"}, Start: "s22"},
		{PID: 23, PPID: 22, Comm: "sh", Args: "/bin/sh -c python3 hook.py", Start: "s23"},
		{PID: 24, PPID: 23, Comm: "python3", Args: "python3 hook.py", Start: "s24"},
		// Hooks directly under the pty host and the daemon test their roles.
		{PID: 26, PPID: 21, Comm: "tmag", Args: "tmag hook claude", Start: "s26"},
		{PID: 28, PPID: 20, Comm: "tmag", Args: "tmag hook claude", Start: "s28"},
		// Spare branch: a second daemon, its spare pty host and the spare worker.
		{PID: 30, PPID: 1, Comm: "claude.exe", Argv: []string{exe, "daemon", "run", "--origin", "transient"}, Start: "s30"},
		{PID: 31, PPID: 30, Comm: "claude.exe", Argv: []string{"claude bg-pty-host", "--bg-pty-host", "/tmp/cc-daemon-1000/a3751f26/spare/a24d02a8.pty.sock", "200", "50", "--", exe, "--bg-spare", "/tmp/cc-daemon-1000/a3751f26/spare/a24d02a8.claim.sock"}, Start: "s31"},
		{PID: 32, PPID: 31, Comm: "claude.exe", Argv: []string{"claude bg-spare", "--bg-spare", "/tmp/cc-daemon-1000/a3751f26/spare/a24d02a8.claim.sock"}, Start: "s32"},
		{PID: 33, PPID: 32, Comm: "tmag", Args: "tmag hook claude", Start: "s33"},
		{PID: 34, PPID: 31, Comm: "tmag", Args: "tmag hook claude", Start: "s34"},
	})
	for _, c := range []struct {
		pid, host int
		kind      string
		role      Role
	}{
		{13, 11, Claude, Terminal}, // an interactive client
		{24, 21, Claude, Service},  // a worker: its pty host hosts the session
		{26, 21, Claude, Service},  // the pty host itself
		{28, 20, Claude, Service},  // the daemon
		{33, 32, Claude, Service},  // the spare worker
		{34, 31, Claude, Service},  // the spare pty host
	} {
		h, ok := pt.HostOf(c.pid)
		if !ok || h.Process.PID != c.host || h.Kind != c.kind || h.Role != c.role {
			t.Errorf("HostOf(%d) = %+v, %v; want %d %s %s", c.pid, h, ok, c.host, c.kind, c.role)
		}
	}
	worker, _ := pt.Get(22)
	if AgentKind(worker) != Claude || ServiceKind(worker) != "" {
		t.Fatalf("the worker is classified as %q/%q, not a client over a service", AgentKind(worker), ServiceKind(worker))
	}
	spare, _ := pt.Get(32)
	if AgentKind(spare) != "" || ServiceKind(spare) != Claude {
		t.Fatalf("the spare worker is classified as %q/%q, not a service", AgentKind(spare), ServiceKind(spare))
	}
	interactive, _ := pt.Get(11)
	if AgentKind(interactive) != Claude || ServiceKind(interactive) != "" {
		t.Fatalf("the interactive client is classified as %q/%q", AgentKind(interactive), ServiceKind(interactive))
	}
}

func TestAliveComparesStart(t *testing.T) {
	pt := NewTable([]Process{{PID: 5, Start: "100"}})
	if !pt.Alive(5, "100") || !pt.Alive(5, "") || pt.Alive(5, "99") || pt.Alive(6, "") {
		t.Fatal("Alive does not tell a reused pid apart")
	}
	self, err := Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	me, ok := self.Get(os.Getpid())
	if !ok || me.Start == "" || !Running(context.Background(), me.PID, me.Start) || Running(context.Background(), me.PID, me.Start+"0") {
		t.Fatalf("own start %q not read back", me.Start)
	}
}

// Gone tells a process that exited, and on Linux one whose pid another
// process took since; it never reports gone a process that runs.
func TestGoneTellsAnExitedProcess(t *testing.T) {
	ctx := context.Background()
	child := exec.Command("sleep", "60")
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = child.Process.Kill() }()
	tb, err := Snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	p, ok := tb.Get(child.Process.Pid)
	if !ok || p.Start == "" {
		t.Fatalf("the child is not in the process table: %+v", p)
	}
	if Gone(ctx, p.PID, p.Start) || Gone(ctx, 0, "") {
		t.Fatal("a running process, or no pid, reads gone")
	}
	if runtime.GOOS == "linux" && !Gone(ctx, p.PID, p.Start+"0") {
		t.Fatal("a pid another process took reads as the process that started first")
	}
	_ = child.Process.Kill()
	_ = child.Wait()
	if !Gone(ctx, p.PID, p.Start) {
		t.Fatal("an exited process reads running")
	}
}

// A process that exited and whose parent has yet to reap it, a zombie, runs
// no more, though its pid still names it: no table holds it, whether read
// from /proc or from ps, Running says it ended, Find finds none, and so does
// Gone where it reads the process (Linux).
func TestAZombieRunsNoMore(t *testing.T) {
	ctx := context.Background()
	child := exec.Command("sleep", "60")
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = child.Process.Kill(); _ = child.Wait() }()
	tb, err := Snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	p, ok := tb.Get(child.Process.Pid)
	if !ok || p.Start == "" {
		t.Fatalf("the child is not in the process table: %+v", p)
	}
	// Killed and not waited for, it is a zombie until this test reaps it.
	if err := child.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		out, err := exec.Command("ps", "-o", "state=", "-p", strconv.Itoa(p.PID)).Output()
		if err != nil {
			t.Skipf("ps does not show the child: %v", err)
		}
		if strings.HasPrefix(strings.TrimSpace(string(out)), "Z") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the killed child is in state %q", out)
		}
	}
	if Running(ctx, p.PID, p.Start) || Running(ctx, p.PID, "") {
		t.Error("a zombie runs")
	}
	if _, ok, err := Find(ctx, p.PID); err != nil || ok {
		t.Errorf("Find reads a zombie: %v, %v", ok, err)
	}
	if runtime.GOOS == "linux" && !Gone(ctx, p.PID, p.Start) {
		t.Error("a zombie is not gone")
	}
	if tb, err := Snapshot(ctx); err != nil {
		t.Fatal(err)
	} else if _, ok := tb.Get(p.PID); ok {
		t.Error("the process table holds a zombie")
	}
	ps, err := readPS(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := NewTable(ps).Get(p.PID); ok {
		t.Error("the table ps reads holds a zombie")
	}
}

func TestPromptNamingAServiceIsNotAService(t *testing.T) {
	// codex "fix app-server issue": the prompt is one argument.
	p := Process{Comm: "codex", Argv: []string{"/usr/bin/codex", "fix app-server issue"}, Args: "/usr/bin/codex fix app-server issue"}
	if got := AgentKind(p); got != Codex {
		t.Fatalf("AgentKind = %q, want codex", got)
	}
	// Without argument boundaries (ps), a prompt starting with a service name.
	p = Process{Comm: "codex", Args: "/usr/bin/codex app-server is down"}
	if got := AgentKind(p); got != Codex {
		t.Fatalf("space-joined prompt: AgentKind = %q", got)
	}
	p = Process{Comm: "codex", Argv: []string{"/usr/bin/codex", "-c", "k=v", "fix app-server issue"}}
	if got := AgentKind(p); got != Codex {
		t.Fatalf("prompt after an option: AgentKind = %q", got)
	}
	p = Process{Comm: "codex", Args: "/usr/bin/codex -m o3 app-server is down"}
	if got := AgentKind(p); got != Codex {
		t.Fatalf("space-joined prompt after an option: AgentKind = %q", got)
	}
	p = Process{Comm: "codex", Argv: []string{"/usr/bin/codex", "resume", "app-server"}}
	if got := AgentKind(p); got != Codex {
		t.Fatalf("a later argument named a service: AgentKind = %q", got)
	}
}

func TestTreeWalks(t *testing.T) {
	tb := NewTable([]Process{
		{PID: 1, PPID: 0, Comm: "init"},
		{PID: 10, PPID: 1, Comm: "zsh"},
		{PID: 11, PPID: 10, Comm: "claude"},
		{PID: 12, PPID: 11, Comm: "bash"},
		{PID: 13, PPID: 12, Comm: "codex", Args: "codex exec"},
	})
	if got := tb.Ancestors(13); len(got) != 5 || got[0] != 13 || got[4] != 1 {
		t.Fatalf("Ancestors = %v", got)
	}
	if p, kind, ok := tb.FindAgent(10); !ok || p.PID != 11 || kind != Claude {
		t.Fatalf("FindAgent picked %+v %q", p, kind)
	}
	cyclic := NewTable([]Process{{PID: 2, PPID: 3}, {PID: 3, PPID: 2}})
	if got := cyclic.Ancestors(2); len(got) != 2 {
		t.Fatalf("cycle not cut: %v", got)
	}
}

func TestLineageIsIncompleteAndCoversTheHook(t *testing.T) {
	table, err := Lineage(context.Background(), os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	if table.Complete() {
		t.Fatal("lineage passed for a complete process table")
	}
	if _, ok := table.Get(os.Getpid()); !ok {
		t.Fatal("lineage does not name the hook")
	}
}

func TestCandidateCommandsCoverEveryAgentAndLauncher(t *testing.T) {
	for _, comm := range []string{"claude", "claude.exe", "codex", "codex-code-mode", "pi", "pi-rpc", "omp", "agy", "node", "MainThread", "node-MainThread", "bun", "deno", "python3", "claude-code-rou"} {
		if !candidateCommand(comm) {
			t.Errorf("%s is not read for its arguments", comm)
		}
	}
	for _, comm := range []string{"sh", "zsh", "sleep", "2.1.317"} {
		if candidateCommand(comm) {
			t.Errorf("%s is read for arguments it cannot need", comm)
		}
	}
}

func TestSnapshotReadsArgumentsOnlyForCandidates(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("command lines come from ps elsewhere")
	}
	// The candidate is this test binary run under the name node: a system
	// binary may pick its program from the path it ran as instead of argv[0],
	// as Ubuntu's multi-call coreutils does, while a Go binary ignores both.
	// The kernel still names the process after the symlink.
	if os.Getenv("TMAG_PROC_TEST_CHILD") != "" {
		time.Sleep(time.Minute)
		return
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(t.TempDir(), "node")
	if err := os.Symlink(exe, link); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(link, "-test.run=^TestSnapshotReadsArgumentsOnlyForCandidates$")
	cmd.Env = append(os.Environ(), "TMAG_PROC_TEST_CHILD=1")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	// execve closes the exec pipe Start waits on before it copies the new argv.
	deadline := time.Now().Add(5 * time.Second)
	for {
		b, _ := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", cmd.Process.Pid))
		if len(b) > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the child's command line stayed empty")
		}
		time.Sleep(10 * time.Millisecond)
	}
	table, err := Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	p, ok := table.Get(cmd.Process.Pid)
	if !ok || p.Comm != "node" || !slices.Equal(p.Argv, cmd.Args) {
		t.Fatalf("candidate process = %+v, %v", p, ok)
	}
	me, ok := table.Get(os.Getpid())
	if !ok || candidateCommand(me.Comm) || me.Args != "" {
		t.Fatalf("non-candidate process = %+v, %v", me, ok)
	}
}

func TestSnapshotFindsSelf(t *testing.T) {
	tb, err := Snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(tb.All()) == 0 {
		t.Fatal("empty process table")
	}
}

func TestPSFallbackReadsProcessGroupsAndStart(t *testing.T) {
	ps, err := readPS(context.Background())
	if err != nil {
		t.Skipf("ps unavailable: %v", err)
	}
	for _, p := range ps {
		if p.PID == os.Getpid() {
			if p.PGID <= 0 || p.Comm == "" || len(strings.Fields(p.Start)) != 5 || !strings.Contains(p.Args, "proc.test") {
				t.Fatalf("own row parsed as %+v", p)
			}
			return
		}
	}
	t.Fatal("ps did not list this process")
}

// Claude Code writes its own start off Linux as `LC_ALL=C TZ=UTC ps -o
// lstart=` prints it, trimmed at its ends, where tmag's process table reads
// lstart in its reader's time zone, eight hours east here, and joins its
// words: the two name the same instant of a process started on a day below
// 10, which ps pads, and only that instant of only that process.
func TestStartedAtTakesClaudeCodesStartForTheSameInstant(t *testing.T) {
	dir := t.TempDir()
	// ps for process 42, started on 2026-11-03 at 07:52:51 UTC, in the C
	// locale.
	shim := `#!/bin/sh
case $TZ in
UTC) start='Tue Nov  3 07:52:51 2026' ;;
TST-8) start='Tue Nov  3 15:52:51 2026' ;;
*) exit 1 ;;
esac
case " $* " in
*" -A "*) echo "   42     1    42    -1 Ss   $start claude" ;;
*" -p 42 "*) echo "$start" ;;
*) exit 1 ;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "ps"), []byte(shim), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("TZ", "TST-8")
	ctx := context.Background()
	table, err := readPS(ctx)
	if err != nil || len(table) != 1 || table[0].Start != "Tue Nov 3 15:52:51 2026" {
		t.Fatalf("tmag reads %+v, %v", table, err)
	}
	own := table[0].Start
	const claude = "Tue Nov  3 07:52:51 2026"
	for _, start := range []string{claude, "Tue Nov 3 07:52:51 2026"} {
		if !StartedAt(ctx, 42, start) {
			t.Errorf("%q is not the start of the process tmag reads as started at %q", start, own)
		}
	}
	for _, c := range []struct {
		pid   int
		start string
	}{
		{42, own}, // tmag's own reading, taken for UTC
		{42, "Tue Nov  3 07:52:52 2026"},
		{42, "7362204"},
		{42, ""},
		{43, claude},
	} {
		if StartedAt(ctx, c.pid, c.start) {
			t.Errorf("%q is the start of process %d", c.start, c.pid)
		}
	}
}

// StartedAt reads a running process's start as Claude Code reads its own,
// with the real ps, whatever zone its caller is in, and nothing of a
// process that exited.
func TestStartedAtReadsAProcessAsClaudeCodeReadsItsOwn(t *testing.T) {
	t.Setenv("TZ", "TST-8")
	ctx := context.Background()
	lstart := func(pid int, env ...string) string {
		t.Helper()
		ps := exec.Command("ps", "-o", "lstart=", "-p", strconv.Itoa(pid))
		ps.Env = append(os.Environ(), env...)
		out, err := ps.Output()
		if err != nil {
			t.Skipf("ps unavailable: %v", err)
		}
		return strings.TrimSpace(string(out))
	}
	self := os.Getpid()
	claude := lstart(self, "LC_ALL=C", "TZ=UTC")
	if !StartedAt(ctx, self, claude) {
		t.Fatalf("this process did not start at %q", claude)
	}
	if local := lstart(self, "LC_ALL=C"); StartedAt(ctx, self, local) {
		t.Fatalf("this process started at %q, in UTC as at %q eight hours east", claude, local)
	}
	child := exec.Command("sleep", "60")
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	exited := lstart(child.Process.Pid, "LC_ALL=C", "TZ=UTC")
	_ = child.Process.Kill()
	_ = child.Wait()
	if StartedAt(ctx, child.Process.Pid, exited) {
		t.Fatalf("a process that exited started at %q", exited)
	}
}

func TestLookPathAll(t *testing.T) {
	a, b := t.TempDir(), t.TempDir()
	for _, dir := range []string{a, b} {
		if err := os.WriteFile(filepath.Join(dir, "tmag"), []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(a, "plain"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	sep := string(filepath.ListSeparator)
	got := LookPathAll("/nonexistent"+sep+b+sep+a+sep+b, "tmag")
	if len(got) != 2 || got[0] != filepath.Join(b, "tmag") || got[1] != filepath.Join(a, "tmag") {
		t.Fatalf("LookPathAll = %v", got)
	}
	if got := LookPathAll(a, "plain"); len(got) != 0 {
		t.Fatalf("found a non-executable file: %v", got)
	}
}

func TestEnvironOfChild(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("process environments are only readable on Linux")
	}
	t.Setenv("PATH", "/tmag-test-path")
	t.Setenv("TMAG_SECRET_TEST", "not to be read")
	cmd := exec.Command("/bin/sleep", "5")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	// The environment is readable only once the child has executed.
	var got map[string]string
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		if got, _ = Environ(cmd.Process.Pid, "PATH", "HOME_UNSET_X"); got["PATH"] != "" {
			break
		}
	}
	if len(got) != 1 || got["PATH"] != "/tmag-test-path" {
		t.Fatalf("Environ = %v", got)
	}
}

func TestUnderTmux(t *testing.T) {
	tb := NewTable([]Process{
		{PID: 1, Comm: "init"},
		{PID: 10, PPID: 1, Comm: "tmux: server"},
		{PID: 11, PPID: 10, Comm: "zsh"},
		{PID: 12, PPID: 11, Comm: "claude"},
		{PID: 20, PPID: 1, Comm: "sshd"},
		{PID: 21, PPID: 20, Comm: "claude"},
		{PID: 30, PPID: 1, Comm: "tmux"},
	})
	for pid, want := range map[int]bool{12: true, 11: true, 21: false, 10: false, 30: false, 0: false, 99: false} {
		if got := tb.UnderTmux(pid); got != want {
			t.Errorf("UnderTmux(%d) = %v, want %v", pid, got, want)
		}
	}
	for pid, want := range map[int]bool{10: true, 30: true, 11: false, 12: false, 1: false} {
		if p, _ := tb.Get(pid); p.Tmux() != want {
			t.Errorf("%q runs tmux: %v, want %v", p.Comm, p.Tmux(), want)
		}
	}
}

// Find reads a process this process table shows running, and finds none
// for a pid that names no process.
func TestFind(t *testing.T) {
	ctx := context.Background()
	me, ok, err := Find(ctx, os.Getpid())
	if err != nil || !ok || me.PID != os.Getpid() || me.Comm == "" || me.Start == "" || me.Tmux() {
		t.Fatalf("Find(self) = %+v, %v, %v", me, ok, err)
	}
	if p, ok, err := Find(ctx, 1<<30); err != nil || ok {
		t.Fatalf("Find of a pid no process has = %+v, %v, %v", p, ok, err)
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, ok, err := Find(canceled, os.Getpid()); err == nil || ok {
		t.Fatalf("Find under a canceled context = %v, %v", ok, err)
	}
}
