package cli

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/ChrAlpha/tmux-agent-experience/internal/proc"
	"github.com/ChrAlpha/tmux-agent-experience/internal/version"
)

// setupPlan lists the commands that bring tmag's plugins in a host to the
// binary's version: tmag always, tmag-peers when peers is set, removed
// otherwise. Every command is idempotent: re-adding a marketplace or a
// plugin succeeds and installs the current version.
func setupPlan(h host, peers bool) [][]string {
	if !h.Present || !h.Listed {
		return nil
	}
	want := map[string]bool{pluginName: true, peersName: peers}
	var plan [][]string
	add := func(argv ...string) { plan = append(plan, argv) }
	if h.fromTmuxPlugin() {
		packagesPlan(h, want, add)
		return plan
	}

	// The marketplace is added with tmag, and refreshed before anything else
	// it provides is installed or updated.
	refresh := false
	for _, name := range []string{pluginName, peersName} {
		p := *h.of(name)
		refresh = refresh || want[name] && (!p.Installed || p.outdated())
	}
	switch {
	case !h.Tmag.Installed && h.CLI == "claude":
		add("claude", "plugin", "marketplace", "add", repo, "--sparse", ".claude-plugin", "plugins/claude")
	case !h.Tmag.Installed:
		add("codex", "plugin", "marketplace", "add", repo, "--sparse", ".agents", "--sparse", "plugins/codex")
	case refresh && h.CLI == "claude":
		add("claude", "plugin", "marketplace", "update", marketplace)
	case refresh:
		add("codex", "plugin", "marketplace", "upgrade", marketplace)
	}

	for _, name := range []string{pluginName, peersName} {
		p, id := *h.of(name), pluginID(name)
		switch {
		case !want[name] && p.Installed && h.CLI == "claude":
			add("claude", "plugin", "uninstall", id)
		case !want[name] && p.Installed:
			add("codex", "plugin", "remove", id)
		case !want[name]:
		case h.CLI == "claude" && !p.Installed:
			add("claude", "plugin", "install", id)
		case h.CLI == "claude":
			if p.outdated() {
				add("claude", "plugin", "update", id)
			}
			if !p.Enabled {
				add("claude", "plugin", "enable", id)
			}
		case !p.Installed || !p.Enabled || p.outdated():
			add("codex", "plugin", "add", id)
		}
	}
	return plan
}

// packagesPlan installs tmag's plugins in Pi, oh-my-pi or Antigravity CLI
// from the tmux plugin's directory, after removing any installed from
// another, and removes those not wanted. Pi enables no plugin from its CLI.
func packagesPlan(h host, want map[string]bool, add func(...string)) {
	if h.Packages == "" {
		return
	}
	for _, name := range []string{pluginName, peersName} {
		p, dir := *h.of(name), filepath.Join(h.Packages, name)
		if h.CLI == "pi" {
			for _, stale := range p.Elsewhere {
				add("pi", "remove", stale)
			}
			switch {
			case want[name] && !p.Installed:
				add("pi", "install", dir)
			case !want[name] && p.Installed:
				add("pi", "remove", dir)
			}
			continue
		}
		if !want[name] {
			if p.Installed || len(p.Elsewhere) > 0 {
				add(h.CLI, "plugin", "uninstall", name)
			}
			continue
		}
		// oh-my-pi links a plugin anew where it links elsewhere. agy runs a
		// copy, which an update of the tmux plugin leaves as it was:
		// installing copies it anew over the old one, and keeps it disabled
		// if it was.
		if !p.Installed || h.CLI == "agy" && p.outdated() {
			add(h.CLI, "plugin", "install", dir)
		}
		if p.Installed && !p.Enabled {
			add(h.CLI, "plugin", "enable", name)
		}
	}
}

// setupState says what tmag's plugins in a host are when nothing is left to do.
func setupState(h host, peers bool) string {
	if h.CLI == "pi" && (!h.Tmag.Enabled || peers && !h.Peers.Enabled) {
		return "tmag's packages are installed, but disabled in Pi's configuration; enable them with pi config"
	}
	if !peers {
		return fmt.Sprintf("tmag plugin %s is installed and enabled; tmag-peers is off (%s)", h.Tmag.Version, peersOption)
	}
	return fmt.Sprintf("tmag and tmag-peers plugins %s are installed and enabled", h.Tmag.Version)
}

func (a *app) cmdSetup(args []string) int {
	fs := flag.NewFlagSet("setup", flag.ContinueOnError)
	yes := fs.Bool("yes", false, "")
	dry := fs.Bool("dry-run", false, "")
	only := fs.String("agent", "", "")
	pos, err := parse(fs, args)
	if err == nil && len(pos) > 0 {
		err = fmt.Errorf("unexpected argument %q", pos[0])
	}
	if err == nil && *only != "" && !proc.IsAgent(*only) {
		err = fmt.Errorf("unknown agent %q", *only)
	}
	if err != nil {
		return a.usageError("setup", err)
	}

	ctx, cancel := a.signalContext()
	defer cancel()
	peers := peersWanted(ctx)
	hosts := probeHosts(ctx, *only)
	type step struct {
		host host
		cmds [][]string
	}
	var steps []step
	fmt.Fprintf(a.stdout, "tmag %s\n\n", version.Version)
	for _, h := range hosts {
		switch plan := setupPlan(h, peers); {
		case h.Unavailable:
			fmt.Fprintf(a.stdout, "%s: host probe incomplete; installation status unknown\n", h.Name)
		case !h.Present:
			fmt.Fprintf(a.stdout, "%s: not installed, skipped\n", h.Name)
		case !h.Listed:
			fmt.Fprintf(a.stdout, "%s: cannot list its plugins; is %s up to date?\n", h.Name, h.CLI)
		case h.Packages == "" && h.fromTmuxPlugin():
			fmt.Fprintf(a.stdout, "%s: %s\n", h.Name, noPackages)
		case len(plan) == 0:
			fmt.Fprintf(a.stdout, "%s: %s\n", h.Name, setupState(h, peers))
		default:
			fmt.Fprintf(a.stdout, "%s: will run\n", h.Name)
			for _, c := range plan {
				fmt.Fprintf(a.stdout, "    %s\n", strings.Join(c, " "))
			}
			steps = append(steps, step{h, plan})
		}
	}
	if len(steps) == 0 || *dry {
		a.setupNotes(ctx, hosts)
		return ExitOK
	}
	if !*yes {
		if !interactive() {
			fmt.Fprintln(a.stdout, "\nRun tmag setup --yes to apply.")
			return ExitOK
		}
		fmt.Fprint(a.stdout, "\nProceed? [Y/n] ")
		answer, err := readAnswer(ctx, a.stdin)
		if err != nil {
			fmt.Fprintln(a.stdout, "\nNothing changed.")
			return ExitError
		}
		if reply := strings.ToLower(strings.TrimSpace(answer)); reply != "" && reply != "y" && reply != "yes" {
			fmt.Fprintln(a.stdout, "Nothing changed.")
			return ExitOK
		}
	}
	for _, s := range steps {
		for _, c := range s.cmds {
			fmt.Fprintf(a.stdout, "\n$ %s\n", strings.Join(c, " "))
			if err := a.runStep(ctx, c); err != nil {
				return a.fail("setup", fmt.Errorf("%s: %w", s.host.Name, err))
			}
		}
	}
	fmt.Fprintln(a.stdout)
	a.setupNotes(ctx, hosts)
	return ExitOK
}

// readAnswer reads the person's answer to a question, or gives up when ctx
// ends: a terminal's read cannot be interrupted, so it is left to the
// process's exit, which follows.
func readAnswer(ctx context.Context, r io.Reader) (string, error) {
	got := make(chan string, 1)
	go func() {
		line, _ := bufio.NewReader(r).ReadString('\n')
		got <- line
	}()
	select {
	case line := <-got:
		return line, nil
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

func (a *app) runStep(ctx context.Context, argv []string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Stdout, cmd.Stderr = a.stdout, a.stderr
	if err := cmd.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return fmt.Errorf("%s exited with %d", argv[0], exit.ExitCode())
		}
		return err
	}
	return nil
}

// setupNotes tells the user what is left after the plugins are in place.
func (a *app) setupNotes(ctx context.Context, hosts []host) {
	for _, h := range hosts {
		if !h.Present {
			continue
		}
		switch h.CLI {
		case "claude":
			fmt.Fprintln(a.stdout, "Claude Code: start a new session in a tmux pane to load the plugin.")
		case "codex":
			fmt.Fprintln(a.stdout, "Codex: start a new session in a tmux pane and approve tmag's hooks with /hooks.")
			if pid, ok, _ := codexDaemon(ctx); ok {
				if problem := daemonBinaryProblem(pid); problem != "" {
					fmt.Fprintln(a.stdout, "Codex: "+problem)
				}
			}
		case "pi", "omp", "agy":
			if h.Packages != "" {
				fmt.Fprintln(a.stdout, h.Name+": start a new session in a tmux pane to load tmag's packages.")
			}
		}
	}
}

// noPackages says why Pi, oh-my-pi and Antigravity CLI cannot be connected:
// tmag's packages for them come with the tmux plugin.
const noPackages = "tmag's packages for it come with the tmux plugin, and agent hooks run no tmux plugin's tmag; install the tmux plugin with TPM"

func interactive() bool {
	st, err := os.Stdin.Stat()
	return err == nil && st.Mode()&os.ModeCharDevice != 0
}
