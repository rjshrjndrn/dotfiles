#!/usr/bin/env bash
# Global workspace numbers survive an LG unplug/replug:
#   LG off -> its workspaces show on the laptop under the same ids
#   LG on  -> the same ids return to the LG
# Hotplug is simulated by disabling the output. Live session: screens blank
# for a few seconds; `hyprctl reload` restores the configured monitors on exit.
set -euo pipefail

LG=${LG:-HDMI-A-1}
LAPTOP=${LAPTOP:-eDP-1}
LG_RULE=${LG_RULE:-'mode = "3840x2160@60", position = "0x0", scale = 2'}
SETTLE=${SETTLE:-2}

ev() { hyprctl eval "$1" >/dev/null; sleep "$SETTLE"; }
# window address -> workspace id
clients() { hyprctl clients -j | jq -cS '[.[] | select(.workspace.id > 0) | [.address, .workspace.id]] | sort'; }
ids_on() { hyprctl workspaces -j | jq -c --arg m "$1" '[.[] | select(.id > 0 and .monitor == $m) | .id] | sort'; }
fail() { echo "FAIL: $*" >&2; exit 1; }

# Omarchy's monitor watcher re-enables an output when the lid is closed and
# none is left, which undoes the simulated unplug. Pause it for the test.
watchers=$(pgrep -f omarchy-hyprland-monitor-watch || true)
[[ -z $watchers ]] || kill -STOP $watchers
trap '[[ -z $watchers ]] || kill -CONT $watchers 2>/dev/null; hyprctl reload >/dev/null' EXIT

ev "hl.monitor({ output = \"$LAPTOP\", disabled = false, mode = \"preferred\", position = \"1920x90\", scale = 2 })"
base=$(clients)
lg_ids=$(ids_on "$LG")
[[ $lg_ids != "[]" ]] || fail "no workspaces on $LG to track"

ev "hl.monitor({ output = \"$LG\", disabled = true })"
[[ $(clients) == "$base" ]] || fail "LG off renumbered workspaces: $base -> $(clients)"
on_laptop=$(ids_on "$LAPTOP")
jq -e --argjson want "$lg_ids" 'contains($want)' <<<"$on_laptop" >/dev/null \
  || fail "LG off: $lg_ids not on $LAPTOP ($on_laptop)"

ev "hl.monitor({ output = \"$LG\", disabled = false, $LG_RULE })"
[[ $(clients) == "$base" ]] || fail "LG on renumbered workspaces: $base -> $(clients)"
[[ $(ids_on "$LG") == "$lg_ids" ]] || fail "LG on: want $lg_ids on $LG, got $(ids_on "$LG")"

echo "PASS: $LG workspaces $lg_ids kept ids across unplug/replug"
