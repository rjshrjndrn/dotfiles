# Shared by demo.sh and acm.sh: a private tmux (never the user's server), Roam's test server with a faux model, and the checks.
# It waits for text on the screen, with no fixed sleep. PASS or FAIL for each check.
cd "$(dirname "$0")" || exit 1
work=$(mktemp -d)
export CONN="$work/conn" TERM=xterm-256color
unset ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY OPENROUTER_API_KEY TMUX WAYLAND_DISPLAY
node=(node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register)
fail=0 server= ext=
PRINT="This text was in the editor:"
# Not a mise shim: with this empty home, each call of a shim takes much time.
tmux=$(type -ap tmux | grep -v /mise/shims/ | head -1)
# A clipboard with an image, for pi's Ctrl+V. pi writes the image to a file in TMPDIR.
mkdir "$work/bin" "$work/tmp"
cat > "$work/bin/xclip" <<'CLIP'
#!/bin/sh
case "$*" in
*TARGETS*) echo image/png ;;
*image/png*) echo iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII= | base64 -d ;;
*) exit 1 ;;
esac
CLIP
chmod +x "$work/bin/xclip"
tm() { "$tmux" -S "$work/tmux" -f /dev/null "$@"; }
# The next start needs the end of the old server.
tm_end() { local pid; pid=$(tm display -p '#{pid}'); tm kill-server; while kill -0 "$pid" 2>/dev/null; do sleep 0.05; done; }
key() { tm send-keys -t demo "$@"; }
screen() { tm capture-pane -p -t demo 2>/dev/null; }
result() { if [ "$1" = 0 ]; then echo "PASS $2"; else echo "FAIL $2"; fail=1; [ -z "$3" ] || screen | grep -v '^ *$' | tail -"$3"; fi; }
# until_ok <command...>: true when the command is true in 15 s
until_ok() { for _ in $(seq 150); do "$@" && return 0; sleep 0.1; done; return 1; }
has() { screen | grep -qF -- "$1"; }
hasnt() { ! has "$1"; }
see() { until_ok has "$2"; result $? "$1" 20; }
gone() { until_ok hasnt "$2"; result $? "$1" 20; }
# typed <text>: the text is in the editor. The transcript has a space before the text, the editor has none.
typed() { screen | grep -q "^$1"; }
# run <command>: a person types it, sees it and presses Enter
run() { key "$1"; until_ok has "$1"; key Enter; }
peer() { "${node[@]}" peer.mjs "$@"; }
# refused <name> <text on the screen>: the action is refused, and Roam's state is the same as before
refused() { see "$1: refused" "$2"; [ "$(peer state)" = "$state" ]; result $? "$1: Roam unchanged"; }
# refusals <n>: the screen and what scrolled away have n refused branch moves
refusals() { [ "$(tm capture-pane -p -S - -t demo | grep -cF "This Roam server has no tree plugin.")" = "$1" ]; }
# start [reader|list]: the program, as the owner or as a person who may only read. list: without a session id. $ext: more options
start() {
	id='--session "$SESSION"'; [ "$1" = list ] && id=
	# Again if it met the server of the last kill-server, which still ends.
	until_ok tm new-session -d -s demo -x 110 -y 50 "sh -c 'set -a; . \"$CONN\"; $([ "$1" = reader ] && echo 'PI_ROAM_TOKEN=$READER_TOKEN;') DISPLAY=:0 PATH=\"$work/bin:\$PATH\" TMPDIR=\"$work/tmp\" exec node ../bin/pi-roam-tui.mjs --url \"\$URL\" $id $ext'; echo EXIT \$?; exec cat"
	tm set -g escape-time 0
}
stop() { tm kill-server 2>/dev/null; [ -z "$server" ] || { kill "$server" 2>/dev/null; wait "$server" 2>/dev/null; }; rm -rf "$work"; }
trap stop EXIT
trap 'exit 1' INT TERM

# serve [tree | ext]: a new server, without or with 1 plugin. $program: another server program
serve() {
	rm -f "$CONN"
	"${node[@]}" "${program:-fixture.ts}" "$@" & server=$!
	# 45 s: a slow machine needs more than 15 s.
	until_ok test -s "$CONN" || until_ok test -s "$CONN" || until_ok test -s "$CONN" || { echo "FAIL the test server did not start"; exit 1; }
}
