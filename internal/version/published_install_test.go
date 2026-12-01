package version

import (
	"os"
	"os/exec"
	"testing"
)

// Run against the public tag and its archives in a private tmux server.
func TestPublishedTPMInstall(t *testing.T) {
	scratch, err := os.MkdirTemp("/tmp", "tmag-verify-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(scratch) })
	t.Setenv("HOME", scratch)
	t.Setenv("TMUX_TMPDIR", scratch)
	t.Setenv("XDG_CONFIG_HOME", scratch+"/config")
	t.Setenv("XDG_STATE_HOME", scratch+"/state")
	t.Setenv("TMAG_STATE_DIR", scratch+"/records")
	t.Setenv("TMUX_PLUGIN_MANAGER_PATH", scratch+"/plugins/")
	cmd := exec.Command("bash", "-ec", `
unset TMUX TMUX_PANE
export GIT_TERMINAL_PROMPT=0
mkdir -p "$TMUX_PLUGIN_MANAGER_PATH"
git clone -q https://github.com/tmux-plugins/tpm.git "${TMUX_PLUGIN_MANAGER_PATH}tpm"
git -C "${TMUX_PLUGIN_MANAGER_PATH}tpm" checkout -q --detach e261deb1b47614eed3400089ce7197dc68acc4eb
cat > "$HOME/.tmux.conf" <<CONF
set -g @plugin 'ChrAlpha/tmux-agent-experience#v0.9.0'
run-shell '${TMUX_PLUGIN_MANAGER_PATH}tpm/tpm'
CONF
tmux -f /dev/null new-session -d -s install
trap 'tmux kill-server' EXIT
tmux source-file "$HOME/.tmux.conf"
"${TMUX_PLUGIN_MANAGER_PATH}tpm/bin/install_plugins"
plugin="${TMUX_PLUGIN_MANAGER_PATH}tmux-agent-experience"
test "$(git -C "$plugin" rev-parse HEAD)" = 5ac3bd783f5e38380a60019be1fb5af46ff1fea2
tmux source-file "$HOME/.tmux.conf"
for i in $(seq 60); do
    [ -x "$plugin/bin/tmag" ] && break
    sleep 1
done
test "$(tmux show-option -gqv @tmag-plugin-version)" = 0.9.0
test "$("$plugin/bin/tmag" version)" = 'tmag 0.9.0 (tmag/v2)'
"$plugin/bin/tmag" list --json | jq -e '.schema == "tmag/v2"'
tmux list-keys -T prefix | grep 'M-a .*setup'
uname -sm
"$plugin/bin/tmag" version
`)
	out, err := cmd.CombinedOutput()
	t.Logf("%s", out)
	if err != nil {
		t.Fatal(err)
	}
}
