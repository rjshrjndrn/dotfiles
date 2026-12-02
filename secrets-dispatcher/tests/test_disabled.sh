#!/usr/bin/env bash
# After `make secrets-dispatcher-uninstall` the desktop runs stock gnome-keyring:
#   - gnome-keyring-daemon owns org.freedesktop.secrets
#   - no D-Bus activation mask and no gnome-keyring demotion drop-in remain
#   - no secrets-dispatcher unit files or drop-in dirs remain
#   - a keyring write and read succeed without any approval step
# Live check against the user session. Uses a throwaway item, no real secret.
set -euo pipefail

UNITS=$HOME/.config/systemd/user
ATTR=(service secrets-dispatcher-disabled-test)

fail() { echo "FAIL: $*" >&2; exit 1; }
cleanup() { secret-tool clear "${ATTR[@]}" 2>/dev/null || true; }
trap cleanup EXIT

comm=$(busctl --user status org.freedesktop.secrets 2>/dev/null | sed -n 's/^Comm=//p')
[[ $comm == gnome-keyring-d* ]] || fail "org.freedesktop.secrets owner is '$comm', not gnome-keyring"

[[ ! -e $HOME/.local/share/dbus-1/services/org.freedesktop.secrets.service ]] \
  || fail "D-Bus activation mask still present"
[[ ! -e $UNITS/gnome-keyring-daemon.service.d/50-secrets-dispatcher.conf ]] \
  || fail "gnome-keyring demotion drop-in still present"

left=$(compgen -G "$UNITS/secrets-dispatcher*" || true)
[[ -z $left ]] || fail "dispatcher unit files left: $left"

printf 'test-value' | timeout 5 secret-tool store --label=secrets-dispatcher-disabled-test "${ATTR[@]}" \
  || fail "keyring write failed or waited for approval"
[[ $(timeout 5 secret-tool lookup "${ATTR[@]}") == test-value ]] || fail "keyring read failed"

echo "PASS: stock gnome-keyring serves secrets, no dispatcher left"
