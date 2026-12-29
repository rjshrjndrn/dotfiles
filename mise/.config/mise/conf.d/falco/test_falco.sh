#!/usr/bin/env bash
# Live test of the Falco service on this machine. Run: make falco-test
# It uses sudo to read /etc/shadow, because that read must cause an alert.
set -u

ROOT=/usr/local/share/mise/installs/http-falco
LATEST=$ROOT/latest
SIDEKICK=/usr/local/share/mise/installs/github-falcosecurity-falcosidekick
UI=http://127.0.0.1:2802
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

# It uses a temporary fake key, so no program opens a real one.
ssh_key_alert() { # ssh_key_alert <key file name>
	local dir since rc=1
	since=$(date '+%Y-%m-%d %H:%M:%S')
	dir=$(mktemp -d "$HOME/.cache/falco-test.XXXXXX") || return 1
	mkdir "$dir/.ssh"
	echo fake >"$dir/.ssh/$1"
	for _ in $(seq 20); do
		cat "$dir/.ssh/$1" >/dev/null
		sudo journalctl -t falco --since "$since" --no-pager | grep -q "SSH private key read.*$dir/.ssh/$1" && rc=0 && break
		sleep 1
	done
	rm -rf "$dir"
	return $rc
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

# Repeat the read: Falco misses events for a short time after a restart.
shadow_alert() {
	local since
	since=$(date '+%Y-%m-%d %H:%M:%S')
	for _ in $(seq 20); do
		sudo cat /etc/shadow >/dev/null || return 1
		sudo journalctl -t falco --since "$since" --no-pager | grep -q '/etc/shadow' && return 0
		sleep 1
	done
	return 1
}

# The dashboard has no login, so no other machine may reach its two ports.
dashboard_is_local() {
	curl -fsS -m 5 "$UI/" | grep -qi '<title>falcosidekick' || return 1
	curl -fsS -m 5 http://127.0.0.1:2801/readyz || return 1
	! ss -ltnH '( sport = :2801 or sport = :2802 )' | awk '{print $4}' | grep -qv '^127\.0\.0\.1:'
}

# The unit names a version, so it must be the version that mise installed.
dashboard_binary_is_root_only() {
	local bin
	bin=$(systemctl show -p ExecStart --value falcosidekick | grep -o "$SIDEKICK/[^ ;]*/falcosidekick" | head -1)
	[ -n "$bin" ] && root_only_path "$bin"
}

dashboard_not_root() {
	local pid
	pid=$(systemctl show -p MainPID --value falcosidekick)
	[ "$pid" -gt 0 ] && [ "$(stat -c %u "/proc/$pid")" != 0 ]
}

shadow_alert_in_dashboard() {
	local since
	since=$(date -u +%Y-%m-%dT%H:%M:%S)
	for _ in $(seq 20); do
		sudo cat /etc/shadow >/dev/null || return 1
		curl -fsS -m 5 "$UI/api/v1/events/search" | jq -e --arg since "$since" \
			'any(.events[]; .time >= $since and (.output | contains("/etc/shadow")))' && return 0
		sleep 1
	done
	return 1
}

check "binary path is writable only by root" root_only_path "$LATEST/usr/bin/falco"
check "rules path is writable only by root" root_only_path "$LATEST/etc/falco/falco_rules.yaml"
check "plugin path is writable only by root" root_only_path "$LATEST/usr/share/falco/plugins/libcontainer.so"
check "no installed file belongs to a user" no_user_files
check "config is writable only by root" root_only_path /etc/falco/falco.yaml
check "own rules are writable only by root" root_only_path /etc/falco/local_rules.yaml
check "unit is writable only by root" root_only_path /etc/systemd/system/falco.service
check "service starts at boot" systemctl is-enabled falco
check "service is active (eBPF probe loaded)" systemctl is-active falco
check "service runs the latest installed version" runs_latest
check "restart watcher starts at boot" systemctl is-enabled falco-restart.path
check "restart watcher is active" systemctl is-active falco-restart.path
check "web server answers only on 127.0.0.1" local_webserver
check "a read of /etc/shadow causes an alert" shadow_alert
for key in id_test tablet_ed25519 google_compute_engine; do
	check "a read of the SSH key $key causes an alert" ssh_key_alert "$key"
done
check "dashboard binary is writable only by root" dashboard_binary_is_root_only
check "dashboard starts at boot" systemctl is-enabled falcosidekick
check "dashboard does not run as root" dashboard_not_root
check "dashboard answers only on 127.0.0.1" dashboard_is_local
check "a read of /etc/shadow shows in the dashboard" shadow_alert_in_dashboard

if [ "$fails" -gt 0 ]; then
	echo "$fails check(s) failed"
	exit 1
fi
echo "PASS"
