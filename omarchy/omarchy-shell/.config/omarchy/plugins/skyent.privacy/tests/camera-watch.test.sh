#!/bin/sh
# Live test for camera-watch.sh: needs /dev/video0 and inotifywait.
# Each block is "pid comm" lines, then a 0x1e record separator.
set -eu
here=$(dirname "$0")
out=$(mktemp)
sh "$here/../camera-watch.sh" > "$out" &
w=$!
sleep 1
exec 3</dev/video0
sleep 1
exec 3<&-
sleep 1
kids=$(pgrep -P "$w" | tr '\n' ' ')
kill "$w"
sleep 1
left=0
for k in $kids; do kill -0 "$k" 2>/dev/null && { left=$((left + 1)); kill "$k"; }; done
blocks=$(tr -cd '\036' < "$out" | wc -c)
self=$(tr '\036' '\n' < "$out" | grep -c "^$$ " || true)
rm -f "$out"
fail=0
[ "$blocks" -ge 3 ] || { echo "FAIL: want >=3 blocks (start, open, close), got $blocks"; fail=1; }
[ "$self" -ge 1 ] || { echo "FAIL: test shell pid $$ never listed as holder"; fail=1; }
[ "$left" = 0 ] || { echo "FAIL: $left child process(es) still run after TERM"; fail=1; }
[ "$fail" = 0 ] && echo "PASS: $blocks blocks, holder seen"
exit "$fail"
