#!/usr/bin/env bash
# Spec: when gopass needs the PIN and has no terminal (a command that pi runs), it opens a tmux popup.
# The popup shows the gopass call, the command that pi ran and the folder, but no PIN. Each request gets 1 log line.
# 3 wrong PINs, Ctrl-C or no tmux: the command fails, and nothing waits.
# 2 commands that need the PIN at the same time: 1 popup, and both get their keys.
# Uses real gopass and tmux in a temp HOME; the real store and the real tmux server are not touched.
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PINENTRY_DIR="$(cd "$(dirname "$0")/../../pi/.pi/agent/bin" 2>/dev/null && pwd)"
GOPASS_BIN="$(mise which gopass 2>/dev/null || command -v gopass)"
T="$(mktemp -d /tmp/pin-test.XXXXXX)"
export HOME="$T" GOPASS_HOMEDIR="$T" XDG_RUNTIME_DIR="$T/run" TMPDIR="$T/tmp/" GOPASS_NO_NOTIFY=true
export PATH="$T/bin:$(dirname "$GOPASS_BIN"):$PATH"
unset TMUX TMUX_PANE XDG_CONFIG_HOME XDG_STATE_HOME
export PI_SESSION_ID=session-1
LOG="$T/.local/state/pi/gopass-pin.log"
export TMUX_TMPDIR="$T" # with no TMUX, tmux uses the default server: here a second one, never the real one
in_tmux() { tmux -S "$T/in" -f /dev/null "$@"; }   # the tmux that pi runs in
screen() { tmux -S "$T/out" -f /dev/null "$@"; }   # a terminal that shows it
trap 'gopass age agent stop </dev/null >/dev/null 2>&1; screen kill-server; tmux kill-server; in_tmux kill-server; rm -rf "$T"' EXIT 2>/dev/null
fails=0
check() { [ "$2" = "$3" ] || { echo "FAIL: $1: want [$2] got [$3]"; fails=$((fails + 1)); }; }

mkdir -p "$T/run" "$T/tmp" "$T/bin" "$T/work"
git config --global user.name t && git config --global user.email t@t
PIN='a%2 5\"b'
GOPASS_AGE_PASSWORD="$PIN"; export GOPASS_AGE_PASSWORD
gopass config age.agent-enabled false >/dev/null
gopass age identities keygen </dev/null >/dev/null 2>&1
gopass --yes init --crypto age --path "$T/store" \
	"$(gopass age identities </dev/null 2>/dev/null | grep -o 'age1[a-z0-9]*' | head -1)" </dev/null >/dev/null 2>&1
echo secret-ok | gopass cat t/one >/dev/null 2>&1
unset GOPASS_AGE_PASSWORD
# count the PIN requests, then run the real script
printf '#!/bin/sh\necho x >>%s/calls\nexec %s/pinentry "$@"\n' "$T" "$PINENTRY_DIR" >"$T/bin/pinentry"
chmod +x "$T/bin/pinentry"

in_tmux new-session -d -s w -x 100 -y 20 'sleep 300'
screen new-session -d -s o -x 100 -y 22 "tmux -S $T/in attach -t w"
screen new-session -d -s d -x 100 -y 22 "env -u TMUX tmux -f /dev/null new-session -s other"
sleep 2
INSIDE="$(in_tmux display-message -p -t w '#{socket_path},#{pid},0')"
PANE="$(in_tmux list-panes -t w -F '#{pane_id}')"

# a line break, a terminal code and tmux code in the command must do nothing in the popup
CMD="true; gopass cat t/one; exit \$? # first
second $(printf '\033[2J') #(touch $T/ran) $(printf 'x%.0s' {1..300}) END"

# ask <TMUX value> <keys...>: read the secret with no terminal, type the keys in each popup.
# Result: "<output> <exit code> <popups>", and the last popup screen in $T/shown
ask() {
	local tmux=$1 p i
	shift
	: >"$T/calls"; : >"$T/shown"; rm -f "$T/got"
	# as pi does: a process with the name pi starts "bash -c <command>" in a new session, with no terminal
	(
		cd "$T/work" || exit
		export TMUX=$tmux TMUX_PANE=$PANE
		exec -a pi bash -c 'out=$(python3 -c "import os,sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])" bash -c "$1" 2>/dev/null)
			rc=$?; echo "${out:-none} $([ $rc = 0 ] && echo 0 || echo failed)"' pi "$CMD"
	) </dev/null >"$T/got" 2>/dev/null &
	p=$!
	for i in 1 2 3 4 5 6; do
		sleep 2
		kill -0 $p 2>/dev/null || break
		screen capture-pane -p -t d >>"$T/other"
		[ $# -gt 1 ] && { screen send-keys -t o -l "$1"; sleep 0.5; }
		screen capture-pane -p -t o >"$T/shown"
		screen send-keys -t o "${@: -1}"
	done
	if kill -0 $p 2>/dev/null; then pkill -f "^gopass cat t/one"; echo "still waits"; return; fi
	echo "$(cat "$T/got") $(wc -l <"$T/calls" | tr -d ' ')"
}

check "right PIN: gopass gets it" "secret-ok 0 1" "$(ask "$INSIDE" "$PIN" Enter)"
check "the popup says who asks" 1 "$(grep -c 'gopass PIN:' "$T/shown")"
check "the popup does not show the PIN" 0 "$(grep -cF "$PIN" "$T/shown")"
check "the popup shows the gopass call" 1 "$(grep -c 'Entry: *gopass cat t/one ' "$T/shown")"
check "the popup shows the command that pi ran" 1 "$(grep -c 'Command: *true; gopass cat t/one; exit' "$T/shown")"
check "a long command is cut" "1 0" "$(grep -cF '...' "$T/shown") $(grep -c END "$T/shown")"
check "tmux code in the command does not run" "no" "$([ -e "$T/ran" ] && echo yes || echo no)"
check "the popup shows the folder" 1 "$(grep -c 'Folder: *~/work ' "$T/shown")"
check "the log has the time, result, call, folder and session" 1 \
	"$(grep -cE '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}  ok  gopass cat t/one  ~/work  session-1$' "$LOG")"
check "only the user can read the log" "-rw-------" "$(ls -l "$LOG" | cut -c1-10)"
check "wrong PIN: 3 tries, then it fails" "none failed 3" "$(ask "$INSIDE" nope Enter)"
check "Ctrl-C: fails after 1 popup" "none failed 1" "$(ask "$INSIDE" C-c)"
check "no tmux: fails, does not wait" "none failed 1" "$(ask "" Enter)"
check "no tmux: no popup in a different tmux" 0 "$(grep -c 'gopass PIN:' "$T/other")"
check "the log has 1 line for each request" "ok ok ok ok cancelled no-tmux" "$(awk '{print $3}' "$LOG" | xargs)"
check "the log has no PIN and no full command" 0 "$(grep -cF -e "$PIN" -e nope -e 'true;' "$LOG")"
chmod 400 "$LOG"
check "a log that cannot be written does not stop the PIN" "secret-ok 0 1" "$(ask "$INSIDE" "$PIN" Enter)"
check "no PIN pipe stays on disk" 0 "$(find "$T/tmp" -name 'pin.*' | wc -l | tr -d ' ')"

# From here with the gopass agent, as on a real machine. A second unlock makes the first one void,
# so without a lock 2 parallel sk commands need 2 PINs and 1 of them fails.
gopass config age.agent-enabled true >/dev/null
mkdir -p "$T/.local/bin"
ln -s "$ROOT/git/.local/bin/gopass-cat" "$T/.local/bin/gopass-cat"
sed -n '/^function sk() {/,/^}/p' "$ROOT/zsh/.aliases" >"$T/sk.zsh"
for k in k1 k2; do
	ssh-keygen -q -t ed25519 -N '' -C "$k" -f "$T/key"
	GOPASS_AGE_PASSWORD="$PIN" gopass cat "ssh/org/$k" <"$T/key" >/dev/null 2>&1
	rm "$T/key" "$T/key.pub"
done

# parallel: 2 sk commands at the same time, right PIN in each popup. Result: "<popups>, <keys of 1>, <keys of 2>"
parallel() {
	local n i pids=
	gopass age agent lock </dev/null >/dev/null 2>&1
	: >"$T/calls"
	for n in 1 2; do
		TMUX=$INSIDE TMUX_PANE=$PANE python3 -c 'import os,sys; os.setsid() if os.getpid() != os.getpgrp() else 0; os.execvp(sys.argv[1], sys.argv[1:])' \
			zsh -f -c "source $T/sk.zsh; sk org; ssh-add -l >$T/keys$n; ssh-agent -k" </dev/null >/dev/null 2>&1 &
		pids="$pids $!"
	done
	for i in $(seq 40); do
		sleep 1
		# shellcheck disable=SC2086
		kill -0 $pids 2>/dev/null || break
		screen capture-pane -p -t o | grep -q 'gopass PIN:' || continue
		sleep 3 # the second command must come while the popup is open
		screen send-keys -t o -l "$PIN"
		screen send-keys -t o Enter
	done
	echo "$(wc -l <"$T/calls" | tr -d ' '), $(awk '/SHA256/ {print $3}' "$T/keys1" | sort | xargs), $(awk '/SHA256/ {print $3}' "$T/keys2" | sort | xargs)"
}
check "2 parallel sk: 1 PIN, both get their keys" "1, k1 k2, k1 k2" "$(parallel)"

# a gopass that waits for a PIN in a forgotten terminal must not stop all others: here 2 s, not 130 s
sed 's/alarm 130/alarm 2/' "$ROOT/git/.local/bin/gopass-cat" >"$T/bin/cat2" && chmod +x "$T/bin/cat2"
perl -MFcntl=:flock -e 'open my $l, ">>", "$ENV{HOME}/.local/state/gopass-cat.lock"; flock $l, LOCK_EX; sleep 30' &
holder=$!
sleep 1
check "a lock that stays: waits, then reads" "secret-ok" "$(perl -e 'alarm 10; exec @ARGV' cat2 t/one 2>/dev/null)"
kill $holder

[ "$fails" -eq 0 ] && echo "pi pinentry: all tests passed"
exit "$fails"
