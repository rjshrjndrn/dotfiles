#!/usr/bin/env bash
# Live checks for the pipane user service. Run after `make pipane-install`.
# LAN block is not tested here: curl to our own wlan0 IP goes over lo.
set -u
PORT=8222
ENV_FILE="$HOME/.config/pipane/env"
TS_IP=$(tailscale ip -4)
TS_NAME=$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")')
fails=0
check() { # check <name> <expected> <actual>
	if [[ $2 == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: want '$2', got '$3'"; fails=$((fails + 1)); fi
}
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$@"; }

check "unit active" active "$(systemctl --user is-active pipane.service)"
check "token file mode 600" 600 "$(stat -c %a "$ENV_FILE" 2>/dev/null)"
TOKEN=$(sed -n 's/^PIPANE_AUTH_TOKEN=//p' "$ENV_FILE" 2>/dev/null)
check "token set" yes "$([[ ${#TOKEN} -ge 32 ]] && echo yes || echo no)"

# tailscale serve proxies from 127.0.0.1, so local bypass must stay off.
check "localhost needs auth" 401 "$(code "http://127.0.0.1:$PORT/")"
check "bad token rejected" 401 "$(code "http://$TS_IP:$PORT/auth?token=wrong")"
check "good token on tailnet IP" 302 "$(code "http://$TS_IP:$PORT/auth?token=$TOKEN")"
check "cookie opens UI" 200 "$(code -b "pipane_auth=$TOKEN" "http://$TS_IP:$PORT/")"

check "https serve needs auth" 401 "$(code "https://$TS_NAME/")"
check "https serve with cookie" 200 "$(code -b "pipane_auth=$TOKEN" "https://$TS_NAME/")"

PID=$(systemctl --user show -p MainPID --value pipane.service)
check "pipane.dev rendezvous off" "PIPANE_RENDEZVOUS_URL=" \
	"$(tr '\0' '\n' 2>/dev/null <"/proc/$PID/environ" | grep '^PIPANE_RENDEZVOUS_URL=')"

((fails == 0)) && echo "all passed" || { echo "$fails failed"; exit 1; }
