#!/usr/bin/env bash
# Test of the automatic Falco restart after an upgrade. It needs no root.
# It runs the real watcher units as temporary user units, with a fake Falco.
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
UNITS=$XDG_RUNTIME_DIR/systemd/user
ROOT=$(mktemp -d)
fails=0

cleanup() {
	systemctl --user stop falco-iso-restart.path falco-iso-restart.service falco-iso.service 2>/dev/null
	rm -rf "$ROOT" "$UNITS"/falco-iso*
	systemctl --user daemon-reload
}
trap cleanup EXIT

check() { # check <description> <command...>
	local desc=$1
	shift
	if "$@" >/dev/null 2>&1; then
		echo "ok   - $desc"
	else
		echo "FAIL - $desc"
		fails=$((fails + 1))
	fi
}

add_version() {
	mkdir -p "$ROOT/$1/usr/bin"
	cp "$(command -v sleep)" "$ROOT/$1/usr/bin/falco"
}

use_version() { ln -sfn "./$1" "$ROOT/latest"; }

main_pid() { systemctl --user show -p MainPID --value falco-iso.service; }

runs_version() { # wait until the service runs the given version
	for _ in $(seq 60); do
		[ "$(readlink "/proc/$(main_pid)/exe")" = "$ROOT/$1/usr/bin/falco" ] && return 0
		sleep 0.5
	done
	return 1
}

keeps_pid() { # the process must stay the same for longer than the watcher waits
	sleep 12
	[ "$(main_pid)" = "$1" ]
}

add_version 1
use_version 1
mkdir -p "$UNITS"
# The slow stop gives the test time to upgrade again during a restart.
printf '[Service]\nExecStart=%s/latest/usr/bin/falco infinity\nExecStop=sleep 3\nTimeoutStopSec=20\n' "$ROOT" >"$UNITS/falco-iso.service"
for kind in path service; do
	sed -e "s#/usr/local/share/mise/installs/http-falco#$ROOT#g" \
		-e 's/systemctl /systemctl --user /g' \
		-e 's/falco\.service/falco-iso.service/g' -e 's/falco-restart/falco-iso-restart/g' \
		"$HERE/falco-restart.$kind" >"$UNITS/falco-iso-restart.$kind"
done
systemctl --user daemon-reload
systemctl --user start falco-iso.service falco-iso-restart.path
check "the first version runs" runs_version 1

pid=$(main_pid)
mkdir "$ROOT/other"
check "no restart when the version stays the same" keeps_pid "$pid"

rm "$ROOT/latest"
check "no restart while the latest link is missing" keeps_pid "$pid"

add_version 2
use_version 2
rm -rf "${ROOT:?}/1"
check "an upgrade restarts the service on the new version" runs_version 2

add_version 3
use_version 3
sleep 2
add_version 4
use_version 4
check "two quick upgrades end on the last version" runs_version 4

add_version 5
use_version 5
for _ in $(seq 60); do
	[ "$(systemctl --user show -p ActiveState --value falco-iso.service)" = deactivating ] && break
	sleep 0.2
done
add_version 6
use_version 6
check "an upgrade during a restart is not lost" runs_version 6

if [ "$fails" -gt 0 ]; then
	echo "$fails check(s) failed"
	exit 1
fi
echo "PASS"
