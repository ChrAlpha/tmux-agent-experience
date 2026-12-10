package cli

import (
	"context"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/ChrAlpha/tmux-agent-experience/internal/version"
)

// Antigravity CLI lists its plugins by name, each enabled or not, with the
// version of the copy it installed.
func TestAgyHostReadsItsPluginList(t *testing.T) {
	list := `[{"name":"tmag","enabled":false,"version":"` + version.Version + `","source":"antigravity","path":"/h/.gemini/config/plugins/tmag","hooks":["tmag"]},` +
		`{"name":"tmag-peers","enabled":true,"version":"0.0.1","source":"antigravity","path":"/h/.gemini/config/plugins/tmag-peers","skills":["peers"]},` +
		`{"name":"other","enabled":true,"version":"1.0.0","source":"antigravity","path":"/x"}]`
	root := piWorld(t, "agy", list)
	h := agyHostContext(context.Background())
	if !h.Present || !h.Listed || h.Version != "1.5.25" || h.Packages != filepath.Join(root, "plugins", "agy") {
		t.Fatalf("host %+v", h)
	}
	if want := (plugin{Installed: true, Version: version.Version}); !reflect.DeepEqual(h.Tmag, want) {
		t.Errorf("tmag %+v, want %+v", h.Tmag, want)
	}
	if want := (plugin{Installed: true, Enabled: true, Version: "0.0.1"}); !reflect.DeepEqual(h.Peers, want) {
		t.Errorf("tmag-peers %+v, want %+v", h.Peers, want)
	}
	// Enable the one, copy the other anew from the tmux plugin.
	dir := filepath.Join(root, "plugins", "agy")
	want := [][]string{{"agy", "plugin", "enable", "tmag"}, {"agy", "plugin", "install", filepath.Join(dir, "tmag-peers")}}
	if got := setupPlan(h, true); !reflect.DeepEqual(got, want) {
		t.Errorf("plan %q, want %q", got, want)
	}
}

// Without a tmux plugin whose tmag hooks run, there is nothing to copy
// Antigravity CLI's plugins from, and an unreadable list is no empty one.
func TestAgyPluginsComeWithTheTmuxPlugin(t *testing.T) {
	piWorld(t, "agy", "[]")
	t.Setenv("TMUX_PLUGIN_MANAGER_PATH", t.TempDir())
	if h := agyHostContext(context.Background()); !h.Listed || h.Packages != "" || setupPlan(h, true) != nil {
		t.Fatalf("host %+v plans %v", h, setupPlan(h, true))
	}
	piWorld(t, "agy", "Error: no plugins")
	if h := agyHostContext(context.Background()); h.Listed || !h.Unavailable || setupPlan(h, true) != nil {
		t.Fatalf("host %+v plans %v", h, setupPlan(h, true))
	}
}

// doctor warns of an outdated copy in Antigravity CLI, which setup copies
// anew, and not of oh-my-pi's link to the tmux plugin's own, whose version
// the plugin check compares with the binary's.
func TestDoctorWarnsOfAnOutdatedAgyCopy(t *testing.T) {
	old := plugin{Installed: true, Enabled: true, Version: "0.0.1"}
	for cli, want := range map[string]string{"agy": "warn", "omp": "ok"} {
		h := host{CLI: cli, Present: true, Listed: true, Packages: "/p/plugins/" + cli, Tmag: old, Peers: old}
		if status, note := pluginNote(h, true); status != want {
			t.Errorf("%s: %s %s, want %s", cli, status, note, want)
		}
	}
}
