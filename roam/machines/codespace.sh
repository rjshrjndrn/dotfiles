#!/bin/bash
# The Codespace of Roam. It uses a monthly quota while it runs, and the open connection of Roam keeps it awake. So only
# `up` starts it, and the plugin in this folder stops it with `tick` when no agent works there. model/Codespace.tla has the rules.
set -euo pipefail
REPO=lazylua/codespace-vm
PAUSE=${ROAM_CODESPACE_PAUSE:-5}
IDLE=600  # seconds without use, then `tick` stops it
FRESH=180 # seconds after the last tick: older means that the plugin does not run

# `used`: the last use or `up`; no file: there is nothing to stop. `alive`: the last tick without an error.
dir=$HOME/.local/state/roam-codespace
mkdir -p "$dir"
# A time in the future (somebody set the clock back) is old. `stat` is first, or a touch between the 2 calls gives -1.
age() {
	local at age
	at=$(stat -c %Y "$dir/$1" 2>/dev/null || echo 0)
	age=$(($(date +%s) - at))
	echo $((age < 0 ? at : age))
}
watched() { (($(age alive) < FRESH)); }
fail() { echo "$1" >&2; exit 1; }

# A `gh` that hangs, or a child that it leaves, must not keep the lock: then nothing can stop the Codespace.
gh() {
	local code=0
	timeout 100 gh "$@" 9>&- || code=$?
	((code != 124)) || echo "GitHub gave no answer in 100 seconds: gh $1 $2" >&2
	return $code
}

# Sets `name` and `state` ("none" without a Codespace). An error of `gh` ends the script: it is not "none".
look() {
	local row
	row=$(gh codespace list -R "$REPO" --json name,displayName,state -q '.[] | select(.displayName == "roam") | [.name, .state] | @tsv')
	IFS=$'\t' read -r name state <<<"${row%%$'\n'*}" || true
	state=${state:-none}
}

wait_for() {
	for _ in {1..60}; do
		look
		[[ $state != "$1" ]] || return 0
		sleep "$PAUSE"
	done
	fail "The Codespace is still $state, not $1. Try again."
}

NO_PLUGIN="Nothing would stop the Codespace: the plugin roamtui.machines of Roam does not run, or its last stop failed. Tell the user."

exec 9>"$dir/lock"
case ${1-} in
up)
	watched || fail "$NO_PLUGIN"
	flock 9
	touch "$dir/used" # before the start: if this script ends early, `tick` still stops the Codespace
	look
	[[ $state != ShuttingDown ]] || wait_for Shutdown
	case $state in
	none) gh codespace create -R "$REPO" -b main -m standardLinux32gb -d roam --idle-timeout 10m --default-permissions ;;
	Shutdown) gh api -X POST "/user/codespaces/$name/start" --silent ;;
	esac
	wait_for Available
	touch "$dir/used"
	echo "The Codespace runs. Start your work there in the next 10 minutes. Roam stops it 10 minutes after the last agent ends."
	;;
tick) # busy | idle: what the plugin saw
	trap '(($? != 0)) || touch "$dir/alive"' EXIT # after the stop: when it fails, the connections must end
	[[ ${2-} != busy ]] || { touch -c "$dir/used"; exit 0; }
	flock -n 9 || exit 0 # an `up` runs
	[[ -e $dir/used ]] && (($(age used) >= IDLE)) || exit 0
	look
	case $state in
	Available) gh codespace stop -c "$name" ;;
	none | Shutdown) rm "$dir/used" ;;
	esac
	;;
down)
	flock 9
	look
	[[ $state == Available ]] || { echo "Nothing runs ($state)."; exit 0; }
	gh codespace stop -c "$name"
	echo "The Codespace stops."
	;;
state)
	look
	echo "$state"
	;;
proxy)
	exec 9>&-
	watched || fail "$NO_PLUGIN"
	look
	[[ $state == Available && -e $dir/used ]] || fail "The Codespace is stopped, or nobody started it for Roam ($state). Start it on This device: roam-codespace up"
	# This connection keeps the Codespace awake, and can start it again after a stop. When nothing would stop it, the
	# connection ends, and then GitHub stops it.
	(while kill -0 $$ 2>/dev/null; do watched && [[ -e $dir/used ]] || kill $$; sleep "$PAUSE"; done) </dev/null >/dev/null 2>&1 &
	exec gh codespace ssh -c "$name" --stdio -- -i ~/.ssh/codespaces.auto
	;;
*) echo "Usage: roam-codespace up | down | state (for SSH: proxy; for the plugin: tick busy | idle)" >&2; exit 2 ;;
esac
