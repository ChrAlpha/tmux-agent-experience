package cli

import (
	"context"
	"encoding/json"
	"os"
)

// Antigravity CLI installs tmag's plugins from the tmux plugin's own
// directory (plugins/agy), as Pi and oh-my-pi do, but agy plugin install
// copies a plugin into agy's configuration, replacing an earlier copy: an
// installed plugin is current while its version is the binary's.

func agyHostContext(ctx context.Context) host {
	h := agentProbe(ctx, host{Name: "Antigravity CLI", CLI: "agy"}, versionRE)
	if !h.Present || h.Unavailable {
		return h
	}
	h.Packages = packagesDir(os.Getenv, "agy")
	out, err := run(ctx, "agy", "plugin", "list", "--json")
	var list []struct {
		Name    string `json:"name"`
		Enabled bool   `json:"enabled"`
		Version string `json:"version"`
	}
	if err != nil || json.Unmarshal([]byte(out), &list) != nil {
		h.Unavailable = true
		return h
	}
	h.Listed = true
	for _, installed := range list {
		if installed.Name == pluginName || installed.Name == peersName {
			*h.of(installed.Name) = plugin{Installed: true, Enabled: installed.Enabled, Version: hostMetadata(installed.Version, 64)}
		}
	}
	return h
}
