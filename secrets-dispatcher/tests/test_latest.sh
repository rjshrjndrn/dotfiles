#!/usr/bin/env bash
# secrets-dispatcher follows mise upgrades and still gates keyring reads:
#   - the mise config tracks "latest", not a fixed version
#   - the running service executes the mise `latest/` binary
#   - a keyring write waits for approval; a denial fails it and stores nothing
# Live check against the user session. Uses a write so no real secret is read
# and no fixture has to be approved.
# Requires no other pending requests (picks the first one).
set -euo pipefail

MISE_CFG=${MISE_CFG:-$HOME/.config/mise/config.toml}
LATEST=$HOME/.local/share/mise/installs/github-nikicat-secrets-dispatcher/latest/secrets-dispatcher
ATTR=(service secrets-dispatcher-test)

fail() { echo "FAIL: $*" >&2; exit 1; }
cleanup() { secret-tool clear "${ATTR[@]}" 2>/dev/null || true; }
trap cleanup EXIT

grep -qE '^"github:nikicat/secrets-dispatcher" = "latest"$' "$MISE_CFG" \
  || fail "mise config does not track latest"

exec_start=$(systemctl --user show -p ExecStart --value secrets-dispatcher.service)
[[ $exec_start == *"path=$LATEST ;"* ]] || fail "service ExecStart is not $LATEST: $exec_start"

systemctl --user is-active --quiet secrets-dispatcher.service || fail "service not active"
pid=$(systemctl --user show -p MainPID --value secrets-dispatcher.service)
[[ $(readlink -f "/proc/$pid/exe") == "$(readlink -f "$LATEST")" ]] \
  || fail "running binary is not the latest/ target"
secrets-dispatcher service status | grep -q 'no problems found' || fail "service status reports problems"

[[ $(secrets-dispatcher list --json | jq 'length') == 0 ]] || fail "other requests pending"
printf 'test-value' | secret-tool store --label=secrets-dispatcher-test "${ATTR[@]}" 2>/dev/null & store=$!
id=""
for _ in $(seq 20); do
  id=$(secrets-dispatcher list --json | jq -r '.[0].id // .requests[0].id // empty')
  [[ -n $id ]] && break
  sleep 0.5
done
[[ -n $id ]] || { kill $store 2>/dev/null; fail "keyring write did not wait for approval"; }
secrets-dispatcher deny "$id" >/dev/null
if wait $store; then fail "denied write still succeeded"; fi
if secret-tool search "${ATTR[@]}" 2>/dev/null | grep -q .; then fail "denied write stored an item"; fi

echo "PASS: secrets-dispatcher runs latest/ and gates keyring access"
