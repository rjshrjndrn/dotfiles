#!/usr/bin/env bash
# Tests for tmux/.config/tmux/pi-tmux.sh against a real, isolated tmux server.
# TMUX_TMPDIR points tmux at a temp socket dir; your own server is not touched.
# notify-send, hyprctl and fzf are stubs in a temp PATH dir that log their calls.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../.config/tmux/pi-tmux.sh"

T=$(mktemp -d)
export TMUX_TMPDIR="$T/sock" PATH="$T/bin:$PATH" STUB_LOG="$T/log"
unset TMUX TMUX_PANE
# focus waits PI_TMUX_DWELL seconds before its check. Tests that need the wait set it.
export PI_TMUX_DWELL=0
mkdir -p "$T/sock" "$T/bin"
trap 'exec 7>&- 2>/dev/null; tmux kill-server 2>/dev/null; rm -rf "$T"' EXIT

# Stub: log the call, then answer as the real tool would.
cat >"$T/bin/notify-send" <<'EOF'
#!/usr/bin/env bash
printf 'notify-send %s\n' "$*" >>"$STUB_LOG"
# NOTIFY_WAIT: stay open like a notification that waits for a click.
[[ -n ${NOTIFY_WAIT:-} ]] && sleep "$NOTIFY_WAIT"
[[ -n ${NOTIFY_ACTION:-} ]] && echo "$NOTIFY_ACTION"
exit 0
EOF
cat >"$T/bin/hyprctl" <<'EOF'
#!/usr/bin/env bash
printf 'hyprctl %s\n' "$*" >>"$STUB_LOG"
[[ $1 == clients ]] && printf '[{"pid": %s, "class": "term"}]\n' "${WIN_PID:-1}"
exit 0
EOF
cat >"$T/bin/fzf" <<'EOF'
#!/usr/bin/env bash
printf 'fzf %s\n' "$*" >>"$STUB_LOG"
input=$(cat)
printf '%s\n' "$input" >"$STUB_LOG.fzf-input"
if [[ -n ${FZF_PICK:-} ]]; then grep -F -- "$FZF_PICK" <<<"$input" | head -1; else exit 130; fi
EOF
chmod +x "$T/bin/"*

pass=0 fail=0
ok() { pass=$((pass + 1)); printf '  ok   %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  FAIL %s\n' "$1"; }
eq() { [[ $2 == "$3" ]] && ok "$1" || bad "$1: want [$3] got [$2]"; }
has() { grep -qF -- "$2" "$STUB_LOG" 2>/dev/null && ok "$1" || bad "$1: no [$2] in log"; }
# The script starts notify detached: poll for it, or wait a moment to prove it did not run.
wait_log() { for _ in $(seq 30); do grep -qF -- "$1" "$STUB_LOG" 2>/dev/null && return; sleep 0.1; done; }
lacks() { sleep 0.5; grep -qF -- "$2" "$STUB_LOG" 2>/dev/null && bad "$1: [$2] in log" || ok "$1"; }

opt() { tmux display -p -t "$1" "#{$2}"; }

# Fresh server: session s, window 0 (pane A, active) and window 1 (pane B).
# A client is attached through a fifo, so the test can send focus in/out.
setup() {
	exec 7>&- 2>/dev/null
	tmux kill-server 2>/dev/null
	# kill-server returns before the server exits: a new session could join the dying one.
	for _ in $(seq 30); do tmux ls >/dev/null 2>&1 || break; sleep 0.1; done
	rm -f "$STUB_LOG" "$T/in"
	tmux -f /dev/null new -d -s s -x 120 -y 30
	tmux set -g focus-events on
	A=$(tmux display -p -t s:0 '#{pane_id}')
	B=$(tmux new-window -d -t s:1 -P -F '#{pane_id}')
	mkfifo "$T/in"
	(script -qfc "tmux attach -t s" /dev/null <"$T/in" >/dev/null 2>&1 &)
	exec 7>"$T/in"
	for _ in $(seq 30); do [[ -n $(tmux list-clients) ]] && break; sleep 0.1; done
	tmux select-window -t s:0
}
focus_out() { printf '\033[O' >&7; sleep 0.3; }

echo "state"
setup
"$SCRIPT" state "$B" running
eq "running sets the pane state" "$(opt "$B" @pi_state)" running
eq "other panes keep no state" "$(opt "$A" @pi_state)" ""

"$SCRIPT" state "$B" "done"
eq "done on a hidden pane stays done" "$(opt "$B" @pi_state)" done
[[ $(opt "$B" @pi_since) =~ ^[0-9]+$ ]] && ok "done records when it started" || bad "done records when it started"
eq "waiting count is 1" "$(tmux show -gv @pi_waiting)" 1
wait_log notify-send
has "done on a hidden pane sends a desktop notification" "s:1"

setup
"$SCRIPT" state "$A" "done"
eq "done on the pane you look at becomes idle" "$(opt "$A" @pi_state)" idle
eq "no waiting count" "$(tmux show -gv @pi_waiting 2>/dev/null)" ""
lacks "no notification for the pane you look at" notify-send

setup
focus_out
"$SCRIPT" state "$A" "done"
eq "done on a visible pane of an unfocused terminal stays done" "$(opt "$A" @pi_state)" done
wait_log notify-send
has "unfocused terminal gets a notification" "s:0"

setup
"$SCRIPT" state "$A" prompt "Allow rm -rf?"
eq "prompt on the pane you look at stays prompt" "$(opt "$A" @pi_state)" prompt
eq "prompt keeps its title" "$(opt "$A" @pi_title)" "Allow rm -rf?"
eq "prompt counts as waiting" "$(tmux show -gv @pi_waiting)" 1
lacks "no notification for a prompt you look at" notify-send

"$SCRIPT" state "$A" running
eq "running drops the prompt title" "$(opt "$A" @pi_title)" ""

"$SCRIPT" state "$B" prompt "Pick one"
"$SCRIPT" state "$B" clear
eq "clear removes the state" "$(opt "$B" @pi_state)" ""
eq "clear removes the title" "$(opt "$B" @pi_title)" ""
eq "clear removes the start time" "$(opt "$B" @pi_since)" ""
eq "waiting count goes away at 0" "$(tmux show -gv @pi_waiting 2>/dev/null)" ""

echo "focus"
setup
"$SCRIPT" state "$B" "done"
"$SCRIPT" state "$A" prompt "Q?"
eq "two panes wait" "$(tmux show -gv @pi_waiting)" 2
"$SCRIPT" focus "$B"
eq "focus on a pane that you do not see keeps done" "$(opt "$B" @pi_state)" "done"
tmux select-window -t s:1
"$SCRIPT" focus "$B"
eq "focus on a done pane that you see makes it idle" "$(opt "$B" @pi_state)" idle
eq "waiting count drops to 1" "$(tmux show -gv @pi_waiting)" 1
tmux select-window -t s:0
"$SCRIPT" focus "$A"
eq "focus does not clear a prompt" "$(opt "$A" @pi_state)" prompt

echo "focus dwell (R1, model: NoPassThroughClear)"
setup
"$SCRIPT" state "$B" "done"
tmux select-window -t s:1
PI_TMUX_DWELL=0.6 "$SCRIPT" focus "$B" &
sleep 0.2
tmux select-window -t s:0
wait
eq "a quick pass through a pane keeps done" "$(opt "$B" @pi_state)" "done"
tmux select-window -t s:1
PI_TMUX_DWELL=0.6 "$SCRIPT" focus "$B" &
sleep 0.2
eq "done stays during the dwell" "$(opt "$B" @pi_state)" "done"
wait
eq "a stay longer than the dwell makes it idle" "$(opt "$B" @pi_state)" idle

echo "restart (R2, model: NoLostDone, NoGhostIdle)"
setup
"$SCRIPT" state "$B" "done"
"$SCRIPT" state "$B" exit
eq "exit keeps an unseen done" "$(opt "$B" @pi_state)" "done"
eq "exit marks the pane as exited" "$(opt "$B" @pi_exited)" 1
eq "the exited pane still counts" "$(tmux show -gv @pi_waiting)" 1
"$SCRIPT" state "$B" start
eq "start keeps an unseen done" "$(opt "$B" @pi_state)" "done"
eq "start removes the exited mark" "$(opt "$B" @pi_exited)" ""
"$SCRIPT" state "$B" running
"$SCRIPT" state "$B" exit
eq "exit of a running pi removes the state" "$(opt "$B" @pi_state)" ""
eq "exit removes the start time" "$(opt "$B" @pi_since)" ""
"$SCRIPT" state "$B" start
eq "start with no state is idle" "$(opt "$B" @pi_state)" idle
"$SCRIPT" state "$B" "done"
"$SCRIPT" state "$B" exit
tmux select-window -t s:1
"$SCRIPT" focus "$B"
eq "a visit to a pane whose pi quit removes the state" "$(opt "$B" @pi_state)" ""
eq "and the exited mark" "$(opt "$B" @pi_exited)" ""
eq "and the count" "$(tmux show -gv @pi_waiting 2>/dev/null)" ""

# Panes with set states and start times: C (prompt, newest), B (done), D (running), A (no pi).
setup_many() {
	setup
	C=$(tmux split-window -d -t s:1 -c "$HOME" -P -F '#{pane_id}')
	D=$(tmux new-window -d -t s:2 -c "$T" -P -F '#{pane_id}')
	tmux set -p -t "$B" @pi_state "done" \; set -p -t "$B" @pi_since 100
	tmux set -p -t "$C" @pi_state prompt \; set -p -t "$C" @pi_since 300 \; set -p -t "$C" @pi_title "Allow rm?"
	tmux set -p -t "$D" @pi_state running \; set -p -t "$D" @pi_since 50
	# Fixed tags: the groups must not depend on the folder the test runs in.
	tmux set -w -t s:1 @pi_tag alpha \; set -w -t s:2 @pi_tag beta
	sleep 0.3 # let the shells start, so pane_current_path is set
}
client() { tmux list-clients -F '#{client_name}' | head -1; }
where() { tmux display -p -c "$(client)" '#{pane_id}'; }

echo "tag"
setup_many
"$SCRIPT" tag "$C" openreplay
eq "tag sets the tag on the window of the pane" "$(tmux show -wqv -t s:1 @pi_tag)" openreplay
eq "the other pane in that window gets the same tag" "$(opt "$B" @pi_tag)" openreplay
eq "other windows keep no tag" "$(tmux show -wqv -t s:0 @pi_tag)" ""
"$SCRIPT" tag "$C" $'  my\ttask '
eq "tabs become spaces, outer spaces go" "$(opt "$C" @pi_tag)" "my task"
"$SCRIPT" tag "$C" ""
eq "an empty tag removes the tag" "$(tmux show -wqv -t s:1 @pi_tag)" ""
"$SCRIPT" tag "$C" x
"$SCRIPT" tag "$C"
eq "no tag argument removes the tag" "$(tmux show -wqv -t s:1 @pi_tag)" ""

echo "list"
setup_many
out=$("$SCRIPT" list)
eq "lists only pi panes, prompts first, then done, then running" "$(cut -f1 <<<"$out" | tr '\n' ' ')" " $C $B  $D "
eq "a header line starts each group: no pane id, bold tag" "$(sed -n 1p <<<"$out")" $'\t\e[1malpha\e[0m'
line=$(grep -F "$C" <<<"$out")
[[ $line == *prompt* && $line == *s:1* && $line == *"Allow rm?"* ]] && ok "line shows state, window and title" || bad "line shows state, window and title: [$line]"
[[ $line == *"~"* && $line != *"$HOME"* ]] && ok "home folder shows as ~" || bad "home folder shows as ~: [$line]"
grep -F "$D" <<<"$out" | grep -qF "$T" && ok "line shows the pane folder" || bad "line shows the pane folder"
# The status line says "waiting", so the popup uses the same word, in yellow.
YEL=$'\e[33m'
for p in "$C" "$B"; do
	l=$(grep -F "$p" <<<"$out")
	[[ $l == *waiting* ]] && ok "waiting pane $p says waiting" || bad "waiting pane $p says waiting: [$l]"
	[[ $l == *"$YEL"* ]] && ok "waiting pane $p is yellow" || bad "waiting pane $p is yellow"
done
l=$(grep -F "$D" <<<"$out")
[[ $l != *waiting* && $l != *"$YEL"* ]] && ok "running pane is plain" || bad "running pane is plain: [$l]"

echo "list groups"
setup
G=$T/repos
mkdir -p "$G/openreplay/api" "$G/plain"
gitq() { git -c core.hooksPath=/dev/null -c commit.gpgsign=false -c user.name=t -c user.email=t@t "$@" >/dev/null 2>&1; }
gitq -C "$G/openreplay" init
gitq -C "$G/openreplay" commit --allow-empty -m init
gitq -C "$G/openreplay" worktree add "$G/or-wt"
# mkp <window> <folder> <state> <since>: a new window with one pi pane.
mkp() {
	local p
	p=$(tmux new-window -d -t "s:$1" -c "$2" -P -F '#{pane_id}')
	tmux set -p -t "$p" @pi_state "$3" \; set -p -t "$p" @pi_since "$4"
	echo "$p"
}
R1=$(mkp 2 "$G/openreplay" running 10)
R2=$(mkp 3 "$G/openreplay/api" running 20)
R3=$(mkp 4 "$G/or-wt" running 30)
U1=$(mkp 5 "$G/plain" running 40)
X1=$(mkp 6 "$G/plain" running 50)
X2=$(mkp 7 "$G/openreplay" running 60)
tmux set -w -t s:6 @pi_tag zeta \; set -w -t s:7 @pi_tag beta
sleep 0.3
# grp: the list as "[header] pane pane [header] pane".
grp() { "$SCRIPT" list | awk -F'\t' '$1 == "" { printf "[%s] ", $2; next } { printf "%s ", $1 }' | sed 's/\x1b\[[0-9;]*m//g'; }
out=$(grp)
[[ $out == *"[openreplay] $R1 $R2 $R3 "* ]] && ok "no tag: the git repo name, also in a subfolder or a worktree" || bad "no tag: the git repo name, also in a subfolder or a worktree: [$out]"
[[ $out == *"[unknown] $U1 "* ]] && ok "no tag and no git repo: unknown" || bad "no tag and no git repo: unknown: [$out]"
eq "no pi waits: groups A-Z, unknown last; a tag wins over the repo name" "$out" "[beta] $X2 [openreplay] $R1 $R2 $R3 [zeta] $X1 [unknown] $U1 "
tmux set -p -t "$U1" @pi_state "done" \; set -p -t "$X1" @pi_state prompt \; set -p -t "$X1" @pi_since 90
eq "groups with a waiting pi come first, in the order of their first waiting pi" "$(grp)" "[zeta] $X1 [unknown] $U1 [beta] $X2 [openreplay] $R1 $R2 $R3 "

echo "go"
"$SCRIPT" go "$C" "$(client)"
eq "go moves the client to the pane" "$(where)" "$C"

echo "pick"
setup_many
FZF_PICK="s:2" "$SCRIPT" pick "$(client)"
eq "pick goes to the line you select" "$(where)" "$D"
grep -qF "$C" "$STUB_LOG.fzf-input" && ok "fzf gets the list" || bad "fzf gets the list"
has "fzf shows the colors" "--ansi"
"$SCRIPT" pick "$(client)"
eq "pick does nothing when you cancel" "$(where)" "$D"

echo "pick start line"
# start <window> [pane]: put the client there, run pick, print the fzf args.
start() {
	tmux select-window -t "$1"
	[[ -n ${2:-} ]] && tmux select-pane -t "$2"
	: >"$STUB_LOG"
	"$SCRIPT" pick "$(client)"
	cat "$STUB_LOG"
}
# A pi waits (list: 1=C s:1 prompt, 2=B s:1 done, 3=D s:2 running).
setup_many
# Lines: 1=[alpha] 2=C 3=B 4=[beta] 5=D.
[[ $(start s:2) == *"load:pos(2)"* ]] && ok "a waiting pi gets the cursor, not the current one" || bad "a waiting pi gets the cursor, not the current one"
[[ $(start s:1 "$B") == *"load:pos(2)"* ]] && ok "with 2 waiting, the first one gets the cursor" || bad "with 2 waiting, the first one gets the cursor"
[[ $(start s:0) == *"load:pos(2)"* ]] && ok "no pi in the window: the waiting pi gets the cursor" || bad "no pi in the window: the waiting pi gets the cursor"

# No pi waits (list: 1=B s:1, 2=C s:1, 3=D s:2, all running).
setup_many
tmux set -p -t "$B" @pi_state running \; set -p -t "$C" @pi_state running \; set -p -t "$D" @pi_since 500
# Lines: 1=[alpha] 2=B 3=C 4=[beta] 5=D.
[[ $(start s:2) == *"load:pos(5)"* ]] && ok "no pi waits: cursor starts on the pi of the current window" || bad "no pi waits: cursor starts on the pi of the current window"
[[ $(start s:1 "$C") == *"load:pos(3)"* ]] && ok "no pi waits: active pi pane wins over a pi higher in the list" || bad "no pi waits: active pi pane wins over a pi higher in the list"
F=$(tmux split-window -t s:2 -P -F '#{pane_id}')
[[ $(start s:2 "$F") == *"load:pos(5)"* ]] && ok "no pi waits, active pane is not a pi: the pi in that window" || bad "no pi waits, active pane is not a pi: the pi in that window"
[[ $(start s:0) != *"pos("* ]] && ok "no pi waits, no pi in the window: start on the first line" || bad "no pi waits, no pi in the window: start on the first line"

echo "pick marks the current pi (the cursor can be on another line)"
# The pane ids of the lines that fzf got with the mark.
marked() { grep -F '▶' "$STUB_LOG.fzf-input" | cut -f1 | tr '\n' ' '; }
setup_many
start s:2 >/dev/null
eq "the pi of the current window is marked" "$(marked)" "$D "
start s:1 "$B" >/dev/null
eq "the active pi pane is marked, one line only" "$(marked)" "$B "
F=$(tmux split-window -t s:2 -P -F '#{pane_id}')
start s:2 "$F" >/dev/null
eq "active pane is not a pi: the pi in that window is marked" "$(marked)" "$D "
start s:0 >/dev/null
eq "no pi in the window: no mark" "$(marked)" ""

echo "pick and jump skip header lines"
setup_many
start s:1 "$B" >/dev/null
eq "a header line has no mark and no indent" "$(sed -n 1p "$STUB_LOG.fzf-input")" $'\t\e[1malpha\e[0m'
eq "a pane line has the indent" "$(sed -n 2p "$STUB_LOG.fzf-input" | cut -f2 | cut -c1-2)" "  "
FZF_PICK="alpha" "$SCRIPT" pick "$(client)" 2>"$T/err"
eq "Enter on a header does not move you" "$(where)" "$B"
eq "Enter on a header gives no error" "$(cat "$T/err")" ""
# A tag with the word waiting in it is not a waiting pi.
# Lines: 1=[a waiting b] 2=C 3=B 4=[beta] 5=D.
tmux set -w -t s:1 @pi_tag "a waiting b"
[[ $(start s:0) == *"load:pos(2)"* ]] && ok "a header is never the start line" || bad "a header is never the start line"
"$SCRIPT" jump "$(client)"
eq "jump goes past a header to the waiting pi" "$(where)" "$C"

echo "pick with the real fzf"
real_fzf=$(type -ap fzf | grep -v "^$T/bin/" | head -1)
if [[ -z $real_fzf ]]; then
	ok "skip: no real fzf"
else
	mkdir -p "$T/realbin" && ln -sf "$real_fzf" "$T/realbin/fzf"
	# realpick <query> [keys...]: run pick with the real fzf, type the query,
	# press the keys and Enter. Print the pane the client is on after that.
	# Lines: 1=[alpha] 2=C 3=B 4=[<tag of s:2>] 5=D. The client is on A (not a
	# pi), so Enter on a header (no move) shows as A.
	realpick() {
		local q=$1 P k
		shift
		setup_many
		# Default: a search for the tag matches the header and D.
		tmux set -w -t s:2 @pi_tag "${TAG2:-${T##*/}}"
		tmux select-window -t s:0
		# Run pick in a hidden window, so the client stays on s:0.
		P=$(tmux new-window -d -t s:3 -P -F '#{pane_id}' \
			"env -u FZF_DEFAULT_OPTS -u FZF_DEFAULT_OPTS_FILE PATH=$T/realbin:\$PATH $SCRIPT pick $(client)")
		for _ in $(seq 50); do tmux capture-pane -p -t "$P" | grep -q '5/5' && break; sleep 0.1; done
		sleep 0.3 # let the load:pos action run
		[[ -n $q ]] && tmux send-keys -t "$P" -l "$q" && sleep 0.4
		for k in "$@"; do tmux send-keys -t "$P" "$k"; sleep 0.25; done
		tmux send-keys -t "$P" Enter
		sleep 0.5
		where
	}
	eq "Enter goes to the first waiting pi" "$(realpick "")" "$C"
	eq "Down goes to the next pi" "$(realpick "" Down)" "$B"
	eq "Down skips a header" "$(realpick "" Down Down)" "$D"
	eq "Up skips a header" "$(realpick "" Down Down Up)" "$B"
	eq "Up on the first pi stays on it (the top line is a header)" "$(realpick "" Up)" "$C"
	eq "C-j and C-k skip a header too" "$(realpick "" C-j C-j C-j C-k)" "$B"
	eq "C-n skips a header too" "$(realpick "" C-n C-n)" "$D"
	eq "C-p skips a header too" "$(realpick "" C-p)" "$C"
	eq "a search that matches a header puts the cursor on a pi" "$(realpick "${T##*/}")" "$D"
	eq "a search, then Up: the cursor stays on a pi" "$(realpick "${T##*/}" Up)" "$D"
	# "Allow" matches C (title "Allow rm?") and the header Allow-x below it.
	eq "a search, then Down onto a header on the last line: back up" "$(TAG2=Allow-x realpick Allow Down)" "$C"
fi

echo "prefix T binding (the real line from .tmux.conf)"
setup_many
E=$(tmux new-session -d -s t -P -F '#{pane_id}')
tmux set -p -t "$E" @pi_state prompt \; set -p -t "$E" @pi_since 1
# The binding calls the installed path; point it at this repo copy.
grep -E '^bind-key T ' "$HERE/../.tmux.conf" | sed "s|~/.config/tmux/pi-tmux.sh|$SCRIPT|" >"$T/bind.conf"
tmux source-file "$T/bind.conf"
# The popup shell reads the global environment: tell the fzf stub what to pick.
tmux set-environment -g FZF_PICK "t:0"
tmux send-keys -K -c "$(client)" C-b T
for _ in $(seq 30); do [[ $(where) == "$E" ]] && break; sleep 0.1; done
has "the popup runs the picker" "fzf "
eq "prefix T goes to a pane in another session" "$(where)" "$E"
eq "the client is now in that session" "$(tmux display -p -c "$(client)" '#{session_name}')" t
tmux set-environment -gu FZF_PICK

echo "prefix g binding (the real line from .tmux.conf)"
setup_many
grep -E '^bind-key g ' "$HERE/../.tmux.conf" >"$T/bindg.conf"
tmux source-file "$T/bindg.conf"
tmux select-window -t s:1
# ptag <text> [clear]: press prefix g, clear the prompt if asked, type the text, Enter.
ptag() {
	local c
	c=$(client)
	tmux send-keys -K -c "$c" C-b g
	sleep 0.3
	[[ -n ${2:-} ]] && tmux send-keys -K -c "$c" C-u
	[[ -n $1 ]] && tmux send-keys -K -c "$c" -l "$1"
	tmux send-keys -K -c "$c" Enter
	sleep 0.3
}
ptag ""
eq "the prompt starts with the current tag" "$(tmux show -wqv -t s:1 @pi_tag)" alpha
ptag openreplay clear
eq "the typed tag goes on the window of the client" "$(tmux show -wqv -t s:1 @pi_tag)" openreplay
eq "other windows keep their tag" "$(tmux show -wqv -t s:2 @pi_tag)" beta
ptag 'a"b $(echo x) #{pane_id}' clear
eq "quotes, \$( ) and #{ } stay as typed" "$(tmux show -wqv -t s:1 @pi_tag)" 'a"b $(echo x) #{pane_id}'
tmux set -w -t s:1 @pi_tag "a,b"
ptag ""
eq "a comma in the current tag stays" "$(tmux show -wqv -t s:1 @pi_tag)" "a,b"
ptag "" clear
eq "an empty prompt removes the tag" "$(tmux show -wqv -t s:1 @pi_tag)" ""

echo "jump"
setup_many
"$SCRIPT" jump "$(client)"
eq "jump goes to the first waiting pane" "$(where)" "$C"
tmux set -pu -t "$C" @pi_state
"$SCRIPT" jump "$(client)"
eq "next jump goes to the done pane" "$(where)" "$B"
tmux set -pu -t "$B" @pi_state
"$SCRIPT" jump "$(client)"
eq "jump does nothing when no pane waits" "$(where)" "$B"

echo "notify"
setup_many
"$SCRIPT" notify "$C"
has "notification has an Open action" "-A default=Open"
has "notification names the state and window" "prompt · s:1"
has "notification shows the folder and title" "~ — Allow rm?"
eq "a dismissed notification does not move you" "$(where)" "$A"
lacks "a dismissed notification does not focus a window" dispatch

# The tmux client runs inside script(1): call that process the terminal window.
term=$(ps -o ppid= -p "$(tmux list-clients -F '#{client_pid}' | head -1)" | tr -d ' ')
NOTIFY_ACTION=default WIN_PID=$term "$SCRIPT" notify "$C"
has "a click focuses the terminal window of the client" "hyprctl dispatch focuswindow pid:$term"
eq "a click moves the client to the pane" "$(where)" "$C"

echo "lock (model: tmux/model/PiAttention.tla)"
setup
P=()
for _ in 1 2 3 4 5 6; do P+=("$(tmux split-window -d -t s:1 -P -F '#{pane_id}' 2>/dev/null || tmux new-window -d -P -F '#{pane_id}')"); done
for round in 1 2 3; do
	for p in "${P[@]}"; do "$SCRIPT" state "$p" running & done; wait
	for p in "${P[@]}"; do "$SCRIPT" state "$p" prompt "Q$round" & done; wait
	eq "round $round: parallel runs leave the right count (CountRight)" "$(tmux show -gv @pi_waiting)" ${#P[@]}
done

# PI_TMUX_DELAY makes the script sleep between a read and its write.
setup
PI_TMUX_DELAY=1 "$SCRIPT" state "$B" prompt "Q1" &
sleep 0.3
"$SCRIPT" state "$A" prompt "Q2"
wait
eq "a slow run does not write an old count (CountRight)" "$(tmux show -gv @pi_waiting)" 2

setup
tmux set -p -t "$B" @pi_state "done"
tmux select-window -t s:1
PI_TMUX_DELAY=1 "$SCRIPT" focus "$B" &
sleep 0.3
"$SCRIPT" state "$B" running
wait
eq "focus does not drop a state that came while it ran (NoClobber)" "$(opt "$B" @pi_state)" running

setup
NOTIFY_WAIT=5 "$SCRIPT" state "$B" prompt "Q?"
wait_log notify-send
start=$(date +%s%N)
"$SCRIPT" state "$A" running
ms=$((($(date +%s%N) - start) / 1000000))
((ms < 1500)) && ok "an open notification does not hold the lock (${ms}ms)" || bad "an open notification does not hold the lock: ${ms}ms"

echo
echo "pass=$pass fail=$fail"
[[ $fail -eq 0 ]]
