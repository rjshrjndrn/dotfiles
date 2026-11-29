#!/usr/bin/env bash
# Laptop panel turning off while the LG stays on must not strand workspaces:
# every workspace that lived on the laptop moves to the LG, keeps its id and
# can be focused there. Live session: screens blank briefly.
set -euo pipefail

LG=${LG:-HDMI-A-1}
LAPTOP=${LAPTOP:-eDP-1}
SETTLE=${SETTLE:-2}

ev() { hyprctl eval "$1" >/dev/null; sleep "$SETTLE"; }
ws_mon() { hyprctl workspaces -j | jq -r --argjson id "$1" '.[] | select(.id == $id) | .monitor'; }
stranded() { hyprctl workspaces -j | jq -c --arg m "$LAPTOP" '[.[] | select(.id > 0 and .monitor == $m) | .id]'; }
fail() { echo "FAIL: $*" >&2; exit 1; }

watchers=$(pgrep -f omarchy-hyprland-monitor-watch || true)
[[ -z $watchers ]] || kill -STOP $watchers
trap '[[ -z $watchers ]] || kill -CONT $watchers 2>/dev/null; hyprctl reload >/dev/null' EXIT

ev "hl.monitor({ output = \"$LAPTOP\", disabled = false, mode = \"preferred\", position = \"1920x90\", scale = 2 })"
# Put a workspace that has windows on the laptop.
ws=$(hyprctl workspaces -j | jq -r '[.[] | select(.id > 0 and .windows > 0)][0].id')
[[ $ws != null ]] || fail "no workspace with windows to track"
hyprctl dispatch "hl.dsp.workspace.move({ workspace = \"$ws\", monitor = \"$LAPTOP\" })" >/dev/null
sleep "$SETTLE"
[[ $(ws_mon "$ws") == "$LAPTOP" ]] || fail "setup: ws $ws not on $LAPTOP"

for how in rule reload; do
  if [[ $how == rule ]]; then
    ev "hl.monitor({ output = \"$LAPTOP\", disabled = true })"
  else
    # The clamshell path: generated config disables the panel, reload applies it.
    ev "hl.monitor({ output = \"$LAPTOP\", disabled = false, mode = \"preferred\", position = \"1920x90\", scale = 2 })"
    hyprctl dispatch "hl.dsp.workspace.move({ workspace = \"$ws\", monitor = \"$LAPTOP\" })" >/dev/null
    sleep "$SETTLE"
    hyprctl reload >/dev/null; sleep "$SETTLE"
    hyprctl monitors all -j | jq -e --arg m "$LAPTOP" '.[] | select(.name == $m) | .disabled' >/dev/null \
      || { echo "SKIP reload: config leaves $LAPTOP enabled"; continue; }
  fi
  [[ $(stranded) == "[]" ]] || fail "$how: workspaces stranded on disabled $LAPTOP: $(stranded)"
  [[ $(ws_mon "$ws") == "$LG" ]] || fail "$how: ws $ws on '$(ws_mon "$ws")', want $LG"
  hyprctl dispatch "hl.dsp.focus({ workspace = \"$ws\" })" >/dev/null; sleep 1
  shown=$(hyprctl monitors -j | jq -r --arg m "$LG" '.[] | select(.name == $m) | .activeWorkspace.id')
  [[ $shown == "$ws" ]] || fail "$how: focus ws $ws shows $shown on $LG"
done

echo "PASS: ws $ws reachable on $LG after $LAPTOP turned off"
