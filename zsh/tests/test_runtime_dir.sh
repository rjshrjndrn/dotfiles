#!/usr/bin/env bash
# Spec: a login without XDG_RUNTIME_DIR (Tailscale SSH) gets the standard folder of the user, so that all
# sessions use the same gopass agent. A value that is already set stays. Without the folder, nothing is set.
set -u
EXPORTS="$(cd "$(dirname "$0")/.." && pwd)/.exports.sh"
fails=0
check() { [ "$2" = "$3" ] || { echo "FAIL: $1: want [$2] got [$3]"; fails=$((fails + 1)); }; }
get() { env -u XDG_RUNTIME_DIR "$@" zsh -fc 'source "$0" 2>/dev/null; sh -c "echo \$XDG_RUNTIME_DIR"' "$EXPORTS"; }

want=""
[ -d "/run/user/$(id -u)" ] && want="/run/user/$(id -u)"
check "missing: standard folder if it exists" "$want" "$(get)"
check "already set: not changed" "/tmp/mine" "$(get XDG_RUNTIME_DIR=/tmp/mine)"

[ "$fails" -eq 0 ] && echo "runtime dir: all tests passed"
exit "$fails"
