package tmux

import "testing"

func TestVersionAtLeast(t *testing.T) {
	for v, want := range map[string]bool{
		"3.2": true, "3.3a": true, "3.8": true, "4.0": true, "3.1c": false, "2.9": false,
		"next-3.9": true, "master": true, "openbsd-7.6": true,
	} {
		if got := VersionAtLeast(v, 3, 2); got != want {
			t.Errorf("VersionAtLeast(%q) = %v, want %v", v, got, want)
		}
	}
}

func TestSocketFromEnv(t *testing.T) {
	if got := SocketFromEnv("/tmp/tmux-1000/default,117113,5"); got != "/tmp/tmux-1000/default" {
		t.Fatal(got)
	}
}

func TestServerPIDFromEnv(t *testing.T) {
	for env, want := range map[string]int{ // 0 for no pid named
		"/tmp/tmux-1000/default,117113,5": 117113,
		"/tmp/tmux-1000/default,117113":   0,
		"/tmp/tmux-1000/a,b,117113,5":     0, // tmux's socket ends at the first comma
		"/tmp/tmux-1000/default,0,0":      0,
		"/tmp/tmux-1000/default,-1,0":     0,
		"/tmp/tmux-1000/default,,0":       0,
		"/tmp/tmux-1000/default":          0,
		"":                                0,
	} {
		pid, ok := ServerPIDFromEnv(env)
		if ok != (want != 0) || ok && pid != want {
			t.Errorf("ServerPIDFromEnv(%q) = %d, %v; want %d", env, pid, ok, want)
		}
	}
}
