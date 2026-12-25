#!/bin/bash
# The real program in a tmux of its own (never the user's tmux server), on Roam's test server and a faux model.
# It waits for text on the screen, with no fixed sleep. PASS or FAIL for each check; exit 1 on a FAIL.
cd "$(dirname "$0")" || exit 1
work=$(mktemp -d)
export CONN="$work/conn" TERM=xterm-256color
unset ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY OPENROUTER_API_KEY TMUX
node=(node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register)
fail=0 server=
# Not a mise shim: with this empty home, each call of a shim takes much time.
tmux=$(type -ap tmux | grep -v /mise/shims/ | head -1)
tm() { "$tmux" -L piroam-test -f /dev/null "$@"; }
key() { tm send-keys -t demo "$@"; }
screen() { tm capture-pane -p -t demo 2>/dev/null; }
result() { if [ "$1" = 0 ]; then echo "PASS $2"; else echo "FAIL $2"; fail=1; [ -z "$3" ] || screen | grep -v '^ *$' | tail -"$3"; fi; }
# until_ok <command...>: true when the command is true in 15 s
until_ok() { for _ in $(seq 150); do "$@" && return 0; sleep 0.1; done; return 1; }
has() { screen | grep -qF -- "$1"; }
hasnt() { ! has "$1"; }
see() { until_ok has "$2"; result $? "$1" 20; }
gone() { until_ok hasnt "$2"; result $? "$1" 20; }
peer() { "${node[@]}" peer.mjs "$@"; }
# refused <name> <text on the screen>: the action is refused, and Roam's state is the same as before
refused() { see "$1: refused" "$2"; [ "$(peer state)" = "$state" ]; result $? "$1: Roam unchanged"; }
# refusals <n>: the screen and what scrolled away have n refused branch moves
refusals() { [ "$(tm capture-pane -p -S - -t demo | grep -cF "This Roam server has no tree plugin.")" = "$1" ]; }
# start [reader]: the program, as the owner or as a person who may only read
start() {
	tm new-session -d -s demo -x 110 -y 50 "sh -c 'set -a; . \"$CONN\"; ${1:+PI_ROAM_TOKEN=\$READER_TOKEN;} exec node ../bin/pi-roam-tui.mjs --url \"\$URL\" --session \"\$SESSION\"'; echo EXIT \$?; exec cat"
	tm set -g escape-time 0
}
stop() { tm kill-server 2>/dev/null; [ -z "$server" ] || { kill "$server" 2>/dev/null; wait "$server" 2>/dev/null; }; rm -rf "$work"; }
trap stop EXIT
trap 'exit 1' INT TERM

# serve [tree]: a new server, with or without the tree plugin
serve() {
	rm -f "$CONN"
	"${node[@]}" fixture.ts "$@" & server=$!
	until_ok test -s "$CONN" || { echo "FAIL the test server did not start"; exit 1; }
}

echo "== a server without the tree plugin"
serve
peer send "zero, sent before the terminal"
peer wait "ONE:" || { echo "FAIL no answer from the faux model"; exit 1; }

start
see "history drawn" "ONE: the first answer."
# The transcript has a space before the text, the editor has none.
key Up; until_ok eval 'screen | grep -q "^zero, sent before the terminal"'; result $? "Up shows a prompt from before the attach" 20
key C-c
key 'first, typed here' Enter; see "answer drawn" "TWO: the second answer."
peer wait "first, typed here"; result $? "the prompt is on Roam (read by another client)"
peer send "third, from another client"; see "another client's message and answer drawn" "THREE: the third answer."
gone "idle after the answer" "Working"

state=$(peer state)
key '/name Renamed' Enter; refused /name "Not in pi-roam yet: /name"
key '/compact' Enter; refused /compact "Not in pi-roam yet: /compact"
key '/new' Enter; refused /new "Not in pi-roam yet: /new"
key '/resume' Enter; refused /resume "Not in pi-roam yet: /resume"
key '!ls /' Enter; refused '!command' "Not in pi-roam yet: !command"
key C-v; refused "image paste" "Not in pi-roam yet: image paste"
has "Session name set"; [ $? = 1 ]; result $? "no false success line"
key '/tree' Enter; see "tree drawn" "Session Tree"
key Up Up Enter; refused "tree select without the plugin" "This Roam server has no tree plugin."
gone "tree closed" "Session Tree"
# 2 presses, as a person does them: without the pause, the terminal reads Alt+Esc.
key Escape; sleep 0.1; key Escape; see "double Esc opens the tree" "Session Tree"
key Escape; gone "Esc closes the tree" "Session Tree"

key 'run the slow tool' Enter; see "run shown" "Working"
until_ok peer busy; result $? "the slow tool runs"
key 'STEER TEXT' Enter; see "steer queued" "Steering: STEER TEXT"
key 'QUEUED TEXT' M-Enter; see "follow-up queued" "Follow-up: QUEUED TEXT"
until_ok peer inbox 2; result $? "Roam has 2 queued messages"
state=$(peer state)
key '/tree' Enter; see "tree drawn in a run" "Session Tree"
key Up Up Enter; until_ok refusals 2; result $? "tree select in a run: refused again" 20
[ "$(peer state)" = "$state" ]; result $? "tree select in a run: Roam unchanged"
peer busy; result $? "tree select in a run: the run on Roam continues"
key M-Up; refused "Alt+Up in a run" "Not in pi-roam yet: take back queued messages"
key Escape; see "Esc: the notice" "Roam holds 2 withdrawn messages. Take them back on the web page."
gone "Esc: idle" "Working"
gone "Esc: no queued text on the screen, so not in the editor" "STEER TEXT"
hasnt "QUEUED TEXT"; result $? "Esc: the 2nd text is not there too"
peer returned 2; result $? "Esc: another client reads 2 withdrawn messages"
key 'after the stop' Enter; see "the next prompt works" "FIVE: an answer after the stop."
hasnt "Working" || gone "idle again" "Working"
[ "$(peer users)" = "zero, sent before the terminal|first, typed here|third, from another client|run the slow tool|after the stop" ]
result $? "Roam has the prompts, without the 2 withdrawn texts"
key '/quit' Enter; see "quit" "EXIT 0"
calls=$(screen | grep -o 'local model calls = [0-9]*')
tm kill-server

start; see "attach again" "FIVE: an answer after the stop."
kill "$server"; wait "$server" 2>/dev/null; server=
see "socket loss: the program ends" "EXIT 1"
see "socket loss: it says why" "The connection to Roam is lost."
[ "$calls" = "local model calls = 0" ]; result $? "no model call"
echo "$calls"
tm kill-server

echo "== a server with the tree plugin"
# users <texts>: the prompts of the active branch on Roam
users() { [ "$(peer users)" = "$1" ]; }
# typed <text>: the text is in the editor. The transcript has a space before the text, the editor has none.
typed() { screen | grep -q "^$1"; }
serve tree
for text in "zero:ONE:" "first:TWO:" "second:THREE:"; do peer send "${text%%:*}"; peer wait "${text#*:}"; done
start; see "history drawn" "THREE: the third answer."
key '/tree' Enter; see "tree drawn" "Session Tree"
key Up Enter; gone "select of an old prompt: the text after it is gone" "THREE:"
until_ok typed second; result $? "select of an old prompt: it is in the editor" 20
users "zero|first"; result $? "select of an old prompt: the session moved"
key ' again' Enter; see "the answer on the new branch" "THREE: the third answer."
gone "the new branch is idle" "Working"
users "zero|first|second again"; result $? "the new branch has the new prompt"
key Up; until_ok typed 'second again'; result $? "Up shows the prompt of this branch" 20
key C-c
# go <text>: /tree, a search for the text, and a select of its last row. Capitals are commands of the tree.
go() { key '/tree' Enter; until_ok has "Session Tree"; key "$1"; until_ok has "search: $1"; key Enter; gone "/tree, select '$1'" "Session Tree"; }
go two; gone "select of an old answer: the text after it is gone" "THREE:"
users "zero|first"; result $? "select of an old answer: the session moved"
typed second; [ $? = 1 ]; result $? "select of an old answer: the editor is empty" 20
go three; see "way back: the branch left is drawn" "THREE: the third answer."
users "zero|first|second again"; result $? "way back: the session moved"

key 'run the slow tool' Enter; until_ok peer busy; result $? "the slow tool runs"
key 'QUEUED TEXT' Enter; see "text queued" "Steering: QUEUED TEXT"
go two; gone "select in a run: the run is not on the screen" "run the slow tool"
users "zero|first"; result $? "select in a run: the session moved"
hasnt "Working"; result $? "select in a run: idle" 20
see "select in a run: the notice" '1 withdrawn messages of another branch: "QUEUED TEXT"'

peer stray "a stray text"; see "text for another branch: the notice" 'another branch of this session: "a stray text"'
key '/quit' Enter; see "quit" "EXIT 0"
see "no model call" "local model calls = 0"
tm kill-server

start reader; see "a reader: the history is drawn" "TWO: the second answer."
state=$(peer state); key 'not allowed' Enter; refused "a reader sends" "you may only read this session"
tm kill-server

start; see "attach again: the active branch" "TWO: the second answer."
peer move; see "move by another client: the program ends" "EXIT 1"
see "move by another client: it says why" "Another client moved the session. Start again."
exit $fail
