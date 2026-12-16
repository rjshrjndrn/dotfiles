#!/usr/bin/env bash
# pi-tmux.sh: keep track of pi instances in tmux panes.
#
#   pi extension ──state──▶ pane options @pi_state @pi_since @pi_title
#                                 │
#                     refresh ──▶ global @pi_waiting ──▶ status-right segment
#
# States: idle, running, prompt (blocked on a dialog), done (turn finished).
# prompt and done count as "waiting". done on a pane that you look at
# becomes idle at once; focus (pane-focus-in hook) does the same later.
#
# Usage:
#   pi-tmux.sh state <pane> idle|running|prompt|done|clear [title]
#   pi-tmux.sh focus <pane>
#   pi-tmux.sh refresh
set -u

SELF=$(readlink -f "$0")

# The pane is the active pane of the active window, in a session with a focused client.
seen() {
	local flags sess
	read -r flags sess < <(tmux display -p -t "$1" '#{pane_active}#{window_active} #{session_name}')
	[[ $flags == 11 ]] || return 1
	tmux list-clients -t "$sess" -F '#{client_flags}' 2>/dev/null | grep -q focused
}

refresh() {
	local n client
	n=$(tmux list-panes -a -F '#{@pi_state}' | grep -cxE 'prompt|done')
	if ((n > 0)); then tmux set -g @pi_waiting "$n"; else tmux set -gu @pi_waiting; fi
	tmux list-clients -F '#{client_name}' | while read -r client; do
		tmux refresh-client -S -t "$client" 2>/dev/null
	done
	return 0
}

state() {
	local pane=$1 st=$2 title=${3:-}
	case $st in
	clear)
		tmux set -pu -t "$pane" @pi_state \; set -pu -t "$pane" @pi_since \; set -pu -t "$pane" @pi_title
		;;
	idle | running)
		tmux set -p -t "$pane" @pi_state "$st" \; set -pu -t "$pane" @pi_title
		;;
	prompt | "done")
		local tell=1
		if seen "$pane"; then
			tell=0
			[[ $st == "done" ]] && st=idle
		fi
		tmux set -p -t "$pane" @pi_state "$st" \; set -p -t "$pane" @pi_since "$(date +%s)"
		if [[ -n $title ]]; then tmux set -p -t "$pane" @pi_title "$title"; else tmux set -pu -t "$pane" @pi_title; fi
		((tell)) && setsid -f "$SELF" notify "$pane" >/dev/null 2>&1
		;;
	*)
		echo "unknown state: $st" >&2
		return 2
		;;
	esac
	refresh
}

focus() {
	[[ $(tmux display -p -t "$1" '#{@pi_state}') == "done" ]] || return 0
	tmux set -p -t "$1" @pi_state idle
	refresh
}

notify() {
	local pane=$1 where st title
	IFS=$'\t' read -r where st title < <(tmux display -p -t "$pane" '#{session_name}:#{window_index}	#{@pi_state}	#{@pi_title}')
	notify-send -a pi "π $st · $where" "$title"
}

cmd=${1:-}
shift || true
case $cmd in
state | focus | refresh | notify) "$cmd" "$@" ;;
*)
	sed -n '2,/^set -u/p' "$SELF" | sed '$d; s/^# \{0,1\}//'
	exit 2
	;;
esac
