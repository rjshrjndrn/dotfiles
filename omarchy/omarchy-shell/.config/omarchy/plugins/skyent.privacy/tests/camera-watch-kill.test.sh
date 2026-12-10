#!/bin/sh
# A SIGKILL to camera-watch.sh (Quickshell stops Process children this way on
# shell restart) must not leave its inotifywait running.
set -eu
here=$(dirname "$0")
sh "$here/../camera-watch.sh" > /dev/null &
w=$!
sleep 1
kids=$(pgrep -P "$w" | tr '\n' ' ')
[ -n "$kids" ] || { echo "FAIL: watcher started no child"; exit 1; }
kill -9 "$w"
sleep 2
left=0
for k in $kids; do kill -0 "$k" 2>/dev/null && { left=$((left + 1)); kill "$k"; }; done
[ "$left" = 0 ] || { echo "FAIL: $left child process(es) still run after SIGKILL"; exit 1; }
echo "PASS: no child left after SIGKILL"
