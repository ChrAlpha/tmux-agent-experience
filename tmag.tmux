#!/usr/bin/env bash
# tmux-agent-experience: agent awareness inside tmux.
#
# Installs the tmag binary next to this file, then sets up key bindings,
# alerts and status-line placeholders. Every default can be changed or turned
# off with the options below; nothing outside the plugin directory is written.
#
#   @tmag-key-picker  a           prefix key for a tree of panes with agents
#   @tmag-key-jump    A           prefix key to jump to the agent waiting longest
#   @tmag-key-setup   M-a         prefix key to connect the coding agents installed, then check
#   @tmag-key-serve   M-r         prefix key to open the local HTTP API in a window
#   @tmag-serve       (unset)     arguments for tmag serve: --addr, --host, --origin, --page
#   @tmag-alert       blocked,finished   alert on these changes: ring a pane's bell, run @tmag-notify
#   @tmag-notify      (unset)     command that tells you of an alert away from the terminal
#   @tmag-answer      on          who may decide prompts with `tmag answer`: on (people), agents, off
#   @tmag-peers       on          tmag setup gives agents the tmag-peers skill, to work with each other
#   @tmag-peer-depth  3           how many times agents may pass on work they were asked for, or off
#   @tmag-start-NAME  (unset)     a command `tmag start NAME` runs, starting with an agent's program
#   @tmag-agents      (unset)     programs whose commands are an agent's, for agents that report nothing
#   @tmag-worktrees   .worktrees  where `tmag start --worktree` adds worktrees, in the repository unless absolute
#   #{tmag_status}               placeholder for status-left / status-right
#
# Set a key option to "off" to leave that key unbound, @tmag-alert to "off" to
# disable bells, @tmag-answer to "off" to answer prompts only in the agent,
# @tmag-peers to "off" to keep tmag out of the agents' context, and
# @tmag-peer-depth to "off" to let agents pass work on without that bound.

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmag="$dir/scripts/tmag"

option() {
	local value
	value="$(tmux show-option -gqv "$1")"
	echo "${value:-$2}"
}

version="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$dir/plugins/codex/tmag/.codex-plugin/plugin.json")"
tmux set-option -g @tmag-plugin-version "$version"

# The worker checks the installed version in the background, so an unresponsive
# executable cannot block tmux's plugin entry point.
tmux run-shell -b "'$dir/scripts/install.sh' '$version'"

# Agent hooks read this to decide when to ring a pane's bell.
tmux set-option -g @tmag-alert "$(option @tmag-alert blocked,finished)"

# `tmag answer` reads this to decide who may answer an agent's prompts, and
# Claude Code's permission hook whether to wait for one beside its dialog.
tmux set-option -g @tmag-answer "$(option @tmag-answer on)"

# `tmag setup` reads this to install the tmag-peers plugin in the agents, or
# to remove it.
tmux set-option -g @tmag-peers "$(option @tmag-peers on)"

# `tmag send` reads this to refuse an agent's ask that would pass work on
# further: a person's prompt starts at 0, and each ask by an agent that owes
# an answer adds one.
tmux set-option -g @tmag-peer-depth "$(option @tmag-peer-depth 3)"

# `tmag start --worktree` adds a worktree here, under the repository's main
# worktree unless the path is absolute.
tmux set-option -g @tmag-worktrees "$(option @tmag-worktrees .worktrees)"

# A pane is live only while its agent still runs in it: a dead pane retained by
# remain-on-exit, a pane another program took, and a pane of the same name that
# replaced an agent without its exit all show nothing. A same-name replacement
# is cleared at the next reconciling read (a session start or end hook, tmag
# status, prune or the picker), not by a tool hook or the pure status format.
live='#{&&:#{@tmag_state},#{==:#{pane_current_command}|#{pane_dead},#{@tmag_cmd}|0}}'

# A pane's live state, for pane-border-format and friends.
if [ -z "$(tmux show-option -gqv @tmag-pane-status)" ]; then
	tmux set-option -g @tmag-pane-status "#{?#{$live},#{@tmag_agent} #{@tmag_state}#{?#{@tmag_kind}, #{@tmag_kind},},}"
fi

# Status-line placeholder: a pure tmux format that counts live panes by
# state, the same panes @tmag-pane-status names. It starts no process.
blocked="#{n:#{S:#{W:#{P:#{?#{&&:#{==:#{@tmag_state},blocked},$live},X,}}}}}"
working="#{n:#{S:#{W:#{P:#{?#{&&:#{==:#{@tmag_state},working},$live},X,}}}}}"
idle="#{n:#{S:#{W:#{P:#{?#{&&:#{==:#{@tmag_state},idle},$live},X,}}}}}"
replacement="#{?$blocked,#[fg=red#,bold]$blocked blocked#[default],}#{?$working,#{?$blocked, · ,}$working working,}#{?$idle,#{?$blocked, · ,#{?$working, · ,}}$idle idle,}"
placeholder='#{tmag_status}'
for name in status-left status-right; do
	value="$(tmux show-option -gqv "$name")"
	case "$value" in
	*"$placeholder"*)
		# Replace every occurrence without a pattern substitution: Bash 5.2
		# treats "&" in a replacement as the matched text, and the format's
		# && conditions would expand to the placeholder.
		rest="$value"
		built=''
		while [ "${rest#*"$placeholder"}" != "$rest" ]; do
			built="${built}${rest%%"$placeholder"*}$replacement"
			rest="${rest#*"$placeholder"}"
		done
		tmux set-option -g "$name" "$built$rest"
		;;
	esac
done

# The picker shows live panes, like the status line, by their options alone,
# so it first clears those of agents that left their pane without a word;
# run-shell finishes before choose-tree runs.
key="$(option @tmag-key-picker a)"
if [ "$key" != off ]; then
	tmux bind-key -N "Choose an agent" "$key" run-shell "'$tmag' prune --server '#{socket_path}'" '\;' \
		choose-tree -Z -f "$live" \
		-F "#{?pane_format,#{@tmag_agent} #{@tmag_state}#{?#{@tmag_kind}, #{@tmag_kind},}  #{pane_current_path},#{?window_format,#{window_name},#{session_windows} windows}}"
fi

key="$(option @tmag-key-jump A)"
if [ "$key" != off ]; then
	tmux bind-key -N "Jump to the agent waiting longest" "$key" \
		run-shell "'$tmag' jump --client '#{client_name}' --server '#{socket_path}' --from '#{pane_id}'"
fi

key="$(option @tmag-key-setup M-a)"
if [ "$key" != off ]; then
	tmux bind-key -N "Connect the coding agents to tmag" "$key" \
		display-popup -E -w 80% -h 80% "'$tmag' setup; echo; '$tmag' doctor; printf '\\nPress Enter to close.'; read -r _"
fi

# The optional local HTTP API runs in a window of its own, for as long as that
# window lives; the key opens it, or tells where it runs.
key="$(option @tmag-key-serve M-r)"
if [ "$key" != off ]; then
	tmux bind-key -N "Open the local tmag HTTP API" "$key" \
		run-shell "'$tmag' serve --open --server '#{socket_path}'"
fi
