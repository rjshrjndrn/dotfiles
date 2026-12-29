#!/usr/bin/env bash
# Live test of the Falco service on this machine. Run: make falco-test
# It uses sudo to read /etc/shadow, because that read must cause an alert.
set -u

ROOT=/usr/local/share/mise/installs/http-falco
LATEST=$ROOT/latest
fails=0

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

# Each path from / to the binary must belong to root, with no write access
# for other users. If not, a user process can replace a root service.
root_only_path() {
	local p
	p=$(readlink -e "$1") || return 1
	while :; do
		[ "$(stat -c %u "$p")" = 0 ] || return 1
		[ -z "$(find "$p" -maxdepth 0 -perm /022)" ] || return 1
		[ "$p" = / ] && return 0
		p=$(dirname "$p")
	done
}

no_user_files() {
	[ -d "$ROOT" ] && [ -z "$(find "$ROOT" ! -user root -print -quit)" ]
}

runs_latest() {
	local pid
	pid=$(systemctl show -p MainPID --value falco)
	[ "$pid" -gt 0 ] || return 1
	systemctl show -p ExecStart --value falco | grep -q "$LATEST/usr/bin/falco" || return 1
	# After an upgrade without a restart, the process still runs the old binary.
	[ "$(sudo readlink "/proc/$pid/exe")" = "$(readlink -e "$LATEST/usr/bin/falco")" ]
}

local_webserver() {
	curl -fsS -m 5 http://127.0.0.1:8765/healthz || return 1
	! ss -ltnH 'sport = :8765' | awk '{print $4}' | grep -qv '^127\.0\.0\.1:'
}

shadow_alert() {
	local since
	since=$(date '+%Y-%m-%d %H:%M:%S')
	sudo cat /etc/shadow >/dev/null || return 1
	for _ in $(seq 10); do
		sudo journalctl -t falco --since "$since" --no-pager | grep -q '/etc/shadow' && return 0
		sleep 1
	done
	return 1
}

check "binary path is writable only by root" root_only_path "$LATEST/usr/bin/falco"
check "rules path is writable only by root" root_only_path "$LATEST/etc/falco/falco_rules.yaml"
check "plugin path is writable only by root" root_only_path "$LATEST/usr/share/falco/plugins/libcontainer.so"
check "no installed file belongs to a user" no_user_files
check "config is writable only by root" root_only_path /etc/falco/falco.yaml
check "unit is writable only by root" root_only_path /etc/systemd/system/falco.service
check "service starts at boot" systemctl is-enabled falco
check "service is active (eBPF probe loaded)" systemctl is-active falco
check "service runs the latest installed version" runs_latest
check "web server answers only on 127.0.0.1" local_webserver
check "a read of /etc/shadow causes an alert" shadow_alert

if [ "$fails" -gt 0 ]; then
	echo "$fails check(s) failed"
	exit 1
fi
echo "PASS"
