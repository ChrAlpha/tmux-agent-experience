package query

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/ChrAlpha/tmux-agent-experience/internal/eventlog"
	"github.com/ChrAlpha/tmux-agent-experience/internal/tmux"
)

// The agents this computer has are those whose programs tmag's PATH finds,
// as the window tmag opens finds them: a file that is no program, or a
// directory, is none. An absolute path is the file system's to answer, and
// a word the window's shell resolves is left to it.
func TestAnAgentIsInstalledWhenItsProgramIsOnPath(t *testing.T) {
	dir := t.TempDir()
	for name, mode := range map[string]os.FileMode{"claude": 0o755, "pi": 0o755, "codex": 0o644} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"), mode); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(dir, "omp"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	if got, want := installedAgents(), []Installed{{Name: "claude", Resume: true}, {Name: "pi", Resume: true}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("installed agents = %+v, want %+v", got, want)
	}
	for word, want := range map[string]bool{
		"claude":                             true,
		"codex":                              false,
		"omp":                                false,
		filepath.Join(dir, "pi"):             true,
		filepath.Join(dir, "codex"):          false,
		filepath.Join(dir, "gone", "claude"): false,
		"~/bin/claude":                       true,
		"$HOME/bin/claude":                   true,
		"bin/claude":                         true,
		"./claude":                           true,
	} {
		if got := onPath(word, ""); got != want {
			t.Errorf("onPath(%q) = %v, want %v", word, got, want)
		}
	}
	t.Setenv("PATH", t.TempDir())
	if got := installedAgents(); got == nil || len(got) != 0 {
		t.Fatalf("a PATH without agents lists %#v", got)
	}
}

// A relative entry of the PATH, an empty one too, is looked up from the
// directory the window opens in, as its shell looks it up, never from the
// one tmag runs in: a start finds there a program tmag's directory lacks,
// and is refused one only tmag's directory has. Without a directory, as
// dirs lists the agents, such an entry may hold any of them.
func TestARelativePathEntryIsLookedUpFromTheWindowsDirectory(t *testing.T) {
	program := func(path string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	window, tmags, none := t.TempDir(), t.TempDir(), t.TempDir()
	program(filepath.Join(window, "bin", "pi"))
	program(filepath.Join(window, "claude"))
	program(filepath.Join(tmags, "bin", "codex"))
	program(filepath.Join(tmags, "codex"))
	t.Chdir(tmags)
	t.Setenv("PATH", strings.Join([]string{"bin", none, ""}, string(os.PathListSeparator)))
	for word, want := range map[string]bool{"pi": true, "claude": true, "codex": false, "omp": false} {
		if got := onPath(word, window); got != want {
			t.Errorf("onPath(%q) in the window's directory = %v, want %v", word, got, want)
		}
	}
	ctx := context.Background()
	if _, _, err := startCommand(ctx, tmux.Server{}, StartOptions{Agent: "pi"}, window); err != nil {
		t.Errorf("a start of pi where its bin has it: %v", err)
	}
	var missing *MissingError
	if _, _, err := startCommand(ctx, tmux.Server{}, StartOptions{Agent: "codex"}, window); !errors.As(err, &missing) {
		t.Errorf("a start of codex, which only tmag's directory has: %v", err)
	}
	want := []Installed{{Name: "claude", Resume: true}, {Name: "codex", Resume: true}, {Name: "pi", Resume: true}, {Name: "omp", Resume: true}, {Name: "agy"}}
	if got := installedAgents(); !reflect.DeepEqual(got, want) {
		t.Errorf("with a relative entry, dirs lists %+v", got)
	}
}

// A program is one this user may run: a file whose execute permission
// belongs to another class than the user's is none, as the window's shell
// would be refused it.
func TestAProgramIsOneTheUserMayExecute(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root may execute a file any class may")
	}
	dir := t.TempDir()
	for name, mode := range map[string]os.FileMode{"claude": 0o700, "pi": 0o001} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"), mode); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", dir)
	for word, want := range map[string]bool{"claude": true, "pi": false, filepath.Join(dir, "pi"): false} {
		if got := onPath(word, ""); got != want {
			t.Errorf("onPath(%q) = %v, want %v", word, got, want)
		}
	}
	if got, want := installedAgents(), []Installed{{Name: "claude", Resume: true}}; !reflect.DeepEqual(got, want) {
		t.Errorf("installed agents = %+v, want %+v", got, want)
	}
}

// A relative entry is looked up from the window's directory as its shell
// hands the path to the kernel: a ".." after a symbolic link leads to the
// parent of where the link goes, not back to the link's.
func TestARelativePathEntryFollowsTheWindowsDirectoryThroughALink(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "real", "project"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "real", "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "real", "bin", "pi"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "link"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "real", "project"), filepath.Join(root, "link", "project")); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", "../bin")
	if !onPath("pi", filepath.Join(root, "link", "project")) {
		t.Error("pi in ../bin from a linked checkout is not found")
	}
}

// A start of a program the window would not find says which agent, and
// whose command names it, as a usage error.
func TestAMissingProgramIsAUsageError(t *testing.T) {
	for _, c := range []struct {
		err  *MissingError
		want string
	}{
		{&MissingError{Agent: "omp", Program: "omp"}, "usage: omp is not on the PATH tmag runs with, the one the window it opens gets"},
		{&MissingError{Agent: "claude", Template: "fast", Program: "claude"}, "usage: @tmag-start-fast runs claude, which is not on the PATH tmag runs with, the one the window it opens gets"},
		{&MissingError{Agent: "claude", Template: "opt", Program: "/opt/ai/claude"}, "usage: @tmag-start-opt runs /opt/ai/claude, which names no program this computer can run"},
	} {
		if got := c.err.Error(); got != c.want || !IsUsage(c.err) {
			t.Errorf("%+v: %q (usage %v), want %q", c.err, got, IsUsage(c.err), c.want)
		}
	}
}

// A resume opens the agent's own picker: its command, or a template's, with
// what opens the picker at its end, which Codex takes as a subcommand after
// the options a template gives.
func TestAResumeAppendsWhatOpensThePicker(t *testing.T) {
	for _, c := range []struct{ agent, command, want string }{
		{"claude", "claude", "claude --resume"},
		{"claude", "claude --model opus", "claude --model opus --resume"},
		{"codex", "codex", "codex resume"},
		{"codex", `/opt/ai/codex -c model_reasoning_effort="low" --no-daemon`, `/opt/ai/codex -c model_reasoning_effort="low" --no-daemon resume`},
		{"pi", "pi", "pi --resume"},
		{"omp", "omp --model mock/mock", "omp --model mock/mock --resume"},
	} {
		if got, err := resumeCommand(c.agent, c.command); err != nil || got != c.want {
			t.Errorf("resume of %q: %q, %v; want %q", c.command, got, err, c.want)
		}
	}
	// Antigravity CLI, which opens no picker from its command line, and a
	// declared agent's program, both missing from resumes, which dirs
	// lists with resume false, are refused a picker.
	for _, agent := range []string{"agy", "amp"} {
		if got, err := resumeCommand(agent, agent); !IsUsage(err) {
			t.Errorf("a resume of %s, which tmag opens no picker of: %q, %v", agent, got, err)
		}
	}
}

// A picker takes no prompt, and lists the sessions that ran in a directory,
// which a worktree a start would add is not: both are refused before tmag
// looks at anything.
func TestAResumeTakesNoPromptNorWorktree(t *testing.T) {
	log := eventlog.Open(t.TempDir())
	for o, want := range map[StartOptions]string{
		{Agent: "claude", Resume: true, Text: "go on"}:   "usage: a resume picker takes no prompt: the person prompts the session they pick there",
		{Agent: "claude", Resume: true, Worktree: "f/x"}: "usage: a resume picker opens in the directory the sessions ran in, which a worktree to add is not",
	} {
		if _, err := Start(context.Background(), log, o); !IsUsage(err) || err.Error() != want {
			t.Errorf("%+v: %v, want %q", o, err, want)
		}
	}
}
