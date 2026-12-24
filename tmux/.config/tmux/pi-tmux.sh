#!/usr/bin/env bash
# pi-tmux.sh: keep track of pi instances in tmux panes.
#
#   pi extension ──state──▶ pane options @pi_state @pi_since @pi_title
#                                 │
#                     refresh ──▶ global @pi_waiting ──▶ status-right segment
#
# States: idle, running, prompt (blocked on a dialog), done (turn finished).
# prompt and done count as "waiting". done on a pane that you look at
# becomes idle at once. focus (pane-focus-in hook) does the same if you
# still see the pane after PI_TMUX_DWELL seconds (default 2), so a quick
# pass through a pane keeps it done. start and exit (pi restart or quit)
# keep an unseen done; a visit to a pane whose pi quit removes its state.
#
# Usage:
#   pi-tmux.sh state <pane> start|exit|idle|running|prompt|done|clear [title]
#   pi-tmux.sh focus <pane>
#   pi-tmux.sh refresh
#   pi-tmux.sh list                 pi panes in tag groups, each after a header line
#                                   (empty pane id); waiting first, oldest first
#   pi-tmux.sh go <pane> [client]
#   pi-tmux.sh pick [client]        fzf over list, then go
#   pi-tmux.sh jump [client]        go to the first waiting pane
#   pi-tmux.sh tag <pane> [name]    set the task tag of the pane's window; no name removes it
set -u

SELF=$(readlink -f "$0")

# The pane is the active pane of the active window, in a session with a focused client.
seen() {
	local flags sess
	read -r flags sess < <(tmux display -p -t "$1" '#{pane_active}#{window_active} #{session_name}')
	[[ $flags == 11 ]] || return 1
	tmux list-clients -t "$sess" -F '#{client_flags}' 2>/dev/null | grep -q focused
}

# One run at a time for state and focus: each one reads and then writes
# shared options (model: tmux/model/PiAttention.tla). The lock goes away
# when the run exits.
lock() {
	exec 9>"${TMUX_TMPDIR:-${XDG_RUNTIME_DIR:-/tmp}}/pi-tmux-$UID.lock"
	flock 9
}

# Tests only: sleep between a read and its write, to make a race visible.
pause() { [[ -z ${PI_TMUX_DELAY:-} ]] || sleep "$PI_TMUX_DELAY"; }

refresh() {
	local n client
	n=$(tmux list-panes -a -F '#{@pi_state}' | grep -cxE 'prompt|done')
	pause
	if ((n > 0)); then tmux set -g @pi_waiting "$n"; else tmux set -gu @pi_waiting; fi
	tmux list-clients -F '#{client_name}' | while read -r client; do
		tmux refresh-client -S -t "$client" 2>/dev/null
	done
	return 0
}

state() {
	local pane=$1 st=$2 title=${3:-}
	lock
	case $st in
	clear)
		forget "$pane"
		;;
	start)
		tmux set -pu -t "$pane" @pi_exited
		[[ $(tmux display -p -t "$pane" '#{@pi_state}') == "done" ]] ||
			tmux set -p -t "$pane" @pi_state idle \; set -pu -t "$pane" @pi_title
		;;
	exit)
		if [[ $(tmux display -p -t "$pane" '#{@pi_state}') == "done" ]]; then
			tmux set -p -t "$pane" @pi_exited 1
		else
			forget "$pane"
		fi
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
		# 9>&-: the notification waits for a click; it must not keep the lock.
		((tell)) && setsid -f "$SELF" notify "$pane" >/dev/null 2>&1 9>&-
		;;
	*)
		echo "unknown state: $st" >&2
		return 2
		;;
	esac
	refresh
}

forget() {
	local o
	for o in @pi_state @pi_since @pi_title @pi_exited; do tmux set -pu -t "$1" "$o"; done
}

# The dwell is outside the lock: a sleep must not block other runs.
focus() {
	sleep "${PI_TMUX_DWELL:-2}"
	lock
	[[ $(tmux display -p -t "$1" '#{@pi_state}') == "done" ]] || return 0
	seen "$1" || return 0
	pause
	if [[ -n $(tmux display -p -t "$1" '#{@pi_exited}') ]]; then
		forget "$1"
	else
		tmux set -p -t "$1" @pi_state idle
	fi
	refresh
}

# The git repo name of a folder, also from a subfolder or a worktree.
repo_name() {
	local d
	d=$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 0
	[[ ${d##*/} == .git ]] && d=${d%/.git}
	d=${d##*/}
	echo "${d%.git}"
}

# The pane lines with the group in front: the window tag, else the git
# repo name, else unknown. US (\x1f) splits the tmux fields, because read
# joins empty fields that a tab splits.
grouped() {
	local us=$'\x1f' id st since win path title tag
	local -A repo=()
	tmux list-panes -a -f '#{@pi_state}' \
		-F "#{pane_id}$us#{@pi_state}$us#{@pi_since}$us#{session_name}:#{window_index}$us#{pane_current_path}$us#{@pi_title}$us#{@pi_tag}" |
		while IFS=$us read -r id st since win path title tag; do
			if [[ -z $tag ]]; then
				[[ -v repo[$path] ]] || repo[$path]=$(repo_name "$path")
				tag=${repo[$path]:-unknown}
			fi
			printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$tag" "$id" "$st" "$since" "$win" "$path" "$title"
		done
}

list() {
	grouped |
		awk -F'\t' -v home="$HOME" 'BEGIN {
			OFS = "\t"
			rank["prompt"] = 0; rank["done"] = 1; rank["running"] = 2; rank["idle"] = 3
			icon["prompt"] = "?"; icon["done"] = "✓"; icon["running"] = "…"; icon["idle"] = "·"
		}
		{
			path = $6
			if (index(path, home) == 1) path = "~" substr(path, length(home) + 1)
			# Same word and color as the status line segment.
			label = icon[$3] " " $3
			if ($3 == "prompt" || $3 == "done") label = "\033[33m" icon[$3] " waiting · " $3 "\033[0m"
			print rank[$3] + 0, $4 + 0, $1, $2, label, $5, path, $7
		}' |
		sort -t$'\t' -k1,1n -k2,2n |
		# Group key: a group with a waiting pi comes first, in the order of its
		# first line. Then the other groups A-Z, unknown last. NR keeps the
		# line order in a group.
		awk -F'\t' 'BEGIN { OFS = "\t" }
		{
			if (!($3 in first)) { first[$3] = NR; wait[$3] = ($1 <= 1) }
			k2 = wait[$3] ? first[$3] : ($3 == "unknown")
			print (wait[$3] ? 0 : 1), k2, $3, NR, $4, $5, $6, $7, $8
		}' |
		sort -t$'\t' -k1,1n -k2,2n -k3,3f -k4,4n |
		awk -F'\t' 'BEGIN { OFS = "\t" }
		{
			if ($3 != group) { group = $3; print "", "\033[1m" group "\033[0m" }
			print $5, $6, $7, $8, $9
		}'
}

tag() {
	local pane=$1 name=${2:-}
	name=${name//$'\t'/ }
	name=$(sed 's/^ *//; s/ *$//' <<<"$name")
	if [[ -n $name ]]; then
		tmux set -w -t "$pane" @pi_tag "$name"
	else
		tmux set -wu -t "$pane" @pi_tag
	fi
}

go() {
	local pane=$1 client=${2:-}
	tmux select-window -t "$pane" \; select-pane -t "$pane"
	tmux switch-client ${client:+-c "$client"} -t "$pane"
}

# The line of the current pi: the active pane of the client if it is a pi,
# else the first pi in its window. No output: no pi in the window.
start_line() {
	local rows=$1 client=$2 win act
	read -r win act < <(tmux display -p ${client:+-c "$client"} '#{window_id} #{pane_id}')
	awk -F'\t' -v act="$act" -v panes=" $(tmux list-panes -t "$win" -F '#{pane_id}' | tr '\n' ' ')" '
		$1 == act { print NR; found = 1; exit }
		!first && index(panes, " " $1 " ") { first = NR }
		END { if (!found && first) print first }' <<<"$rows"
}

pick() {
	local client=${1:-} rows here n sel bind=()
	rows=$(list)
	here=$(start_line "$rows" "$client")
	# Enter goes to the first waiting pi; with none, to the current one.
	n=$(awk -F'\t' '$1 != "" && $2 ~ / waiting / { print NR; exit }' <<<"$rows")
	[[ -n $n ]] || n=$here
	[[ -n $n ]] && bind=(--bind "load:pos($n)")
	# A header has no pane id ({1}): a move onto it moves one more line.
	# A header on the top or the last line (a search can do that) sends the
	# cursor back.
	bind+=(--bind 'down,ctrl-j,ctrl-n:down+transform:[[ -n {1} ]] || { (( FZF_POS >= FZF_MATCH_COUNT )) && echo up || echo down; }'
		--bind 'up,ctrl-k,ctrl-p:up+transform:[[ -n {1} ]] || { (( FZF_POS <= 1 )) && echo down || echo up; }')
	# ▶ marks the current pi, so you see it also when the cursor is elsewhere.
	sel=$(printf '%s' "${rows:+$rows$'\n'}" |
		awk -F'\t' -v h="$here" 'BEGIN { OFS = "\t" } $1 != "" { $2 = (NR == h ? "▶ " : "  ") $2 } { print }' |
		fzf --ansi --delimiter=$'\t' --with-nth=2.. --prompt='π ' --reverse --no-sort "${bind[@]}") || return 0
	# A header line has no pane id: Enter on it does nothing.
	sel=${sel%%$'\t'*}
	[[ -n $sel ]] && go "$sel" "$client"
}

jump() {
	local pane
	pane=$(list | awk -F'\t' '$1 != "" && $2 ~ / waiting / { print $1; exit }')
	[[ -n $pane ]] && go "$pane" "${1:-}"
	return 0
}

# Focus the desktop window of the terminal that runs a tmux client:
# walk up from the client process until hyprctl knows the pid.
focus_terminal() {
	local pid=$1 wins
	wins=$(hyprctl clients -j 2>/dev/null) || return 0
	while [[ -n $pid && $pid -gt 1 ]]; do
		if grep -Eq "\"pid\": ?${pid}[,} ]" <<<"$wins"; then
			hyprctl dispatch focuswindow "pid:$pid" >/dev/null
			return 0
		fi
		pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')
	done
}

# Desktop notification. It waits for a click, then goes to the pane
# on the client that you used last.
notify() {
	local pane=$1 where st title path body action client cpid
	IFS=$'\t' read -r where st path title < <(
		tmux display -p -t "$pane" '#{session_name}:#{window_index}	#{@pi_state}	#{pane_current_path}	#{@pi_title}'
	)
	[[ $path == "$HOME"* ]] && path="~${path#"$HOME"}"
	body=$path
	[[ -n $title ]] && body="$path — $title"
	action=$(notify-send -a pi -A default=Open "π $st · $where" "$body")
	[[ $action == default ]] || return 0
	read -r _ client cpid < <(tmux list-clients -F '#{client_activity} #{client_name} #{client_pid}' | sort -n | tail -1)
	[[ -n ${client:-} ]] || return 0
	focus_terminal "$cpid"
	go "$pane" "$client"
}

cmd=${1:-}
shift || true
case $cmd in
state | focus | refresh | list | go | pick | jump | notify | tag) "$cmd" "$@" ;;
*)
	sed -n '2,/^set -u/p' "$SELF" | sed '$d; s/^# \{0,1\}//' >&2
	exit 2
	;;
esac
