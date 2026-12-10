#!/bin/sh
# Prints the processes that hold a camera open, as "pid comm" lines followed
# by a 0x1e record separator. Prints once at start and again after every
# open, close, plug or unplug of /dev/video*. Apps like Slack open the device
# directly, so PipeWire alone cannot see them.
# find matches link targets without a subprocess per fd (~28k fds here).
scan() {
  find /proc/[0-9]*/fd -lname '/dev/video*' 2>/dev/null | while read -r fd; do
    pid=${fd#/proc/}
    pid=${pid%%/*}
    printf '%s %s\n' "$pid" "$(cat "/proc/$pid/comm" 2>/dev/null)"
  done
  printf '\036\n'
}

# On TERM take the watcher down too. A shell restart SIGKILLs this script,
# which skips the trap, so the kernel also ends inotifywait when we die.
trap 'kill $w 2>/dev/null; exit 0' TERM INT HUP
fifo=$(mktemp -u)
mkfifo "$fifo"
setpriv --pdeathsig TERM inotifywait -m -q -e open,close,create,delete --include '^/dev/video[0-9]+$' --format x /dev > "$fifo" &
w=$!
exec 4< "$fifo"
rm -f "$fifo"
scan
while read -r _ <&4; do scan; done
