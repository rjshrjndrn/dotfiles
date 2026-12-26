#!/bin/bash
# The real program in a tmux of its own (never the user's tmux server), on Roam's test server and a faux model.
# It waits for text on the screen, with no fixed sleep. PASS or FAIL for each check; exit 1 on a FAIL.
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

# serve [tree | ext]: a new server, without or with 1 plugin
serve() {
	rm -f "$CONN"
	"${node[@]}" fixture.ts "$@" & server=$!
	# 45 s: a slow machine needs more than 15 s.
	until_ok test -s "$CONN" || until_ok test -s "$CONN" || until_ok test -s "$CONN" || { echo "FAIL the test server did not start"; exit 1; }
}

echo "== a server without the tree plugin"
serve
peer send "zero, sent before the terminal"
peer wait "ONE:" || { echo "FAIL no answer from the faux model"; exit 1; }

start
see "history drawn" "ONE: the first answer."
title() { [[ "$(tm display-message -p -t demo '#{pane_title}')" == *"Demo - roam" ]]; }
until_ok title; result $? "the title of the terminal has no folder of this machine"
# The transcript has a space before the text, the editor has none.
key Up; until_ok eval 'screen | grep -q "^zero, sent before the terminal"'; result $? "Up shows a prompt from before the attach" 20
key C-c
key 'first, typed here' Enter; see "answer drawn" "TWO: the second answer."
peer wait "first, typed here"; result $? "the prompt is on Roam (read by another client)"
peer send "third, from another client"; see "another client's message and answer drawn" "THREE: the third answer."
gone "idle after the answer" "Working"

see "footer: Roam's model and name" "faux-1"; has "• Demo"; result $? "footer: the name of the session"
key '/model' Enter; see "/model: the list" "Faux: faux-thinking"
key Down Enter; see "/model: the footer shows the new model" "faux-thinking • thinking off"
key BTab; see "Shift+Tab: the next level" "faux-thinking • minimal"
key '/thinking high' Enter; see "/thinking: the footer shows the level" "faux-thinking • high"
hasnt "Model: "; result $? "no line of pi that tells a success"
peer model faux-1; gone "another client sets the model: the footer follows" "faux-thinking"
key '/name Renamed' Enter; see "/name: the footer shows it" "• Renamed"
peer name Renamed; result $? "/name: another client reads it"
peer chat "a word between people"; see "a chat message is drawn" ": a word between people"
key '/compact' Enter; see "/compact: the refusal of Roam" "nothing to compact yet"

key '/new' Enter 'for the new one' Enter; gone "/new: the text of the old session is gone" "THREE:"; see "/new: the model of the old session" "faux-1"
until_ok typed 'for the new one'; result $? "/new: a text sent in the change waits in the editor" 20
key Enter; see "/new: the answer" "ONE: the first answer."; see "/new: Roam names the session" "• for the new one"
peer other 'for the new one'; result $? "/new: the text is in the new session, and not in the old one"
key '/resume' Enter; see "/resume: the list" "Select the session"; see "/resume: a row has a name and an age" "Renamed · 0 min ago"
key Enter; see "/resume: the old session is drawn" "THREE: the third answer."; gone "/resume: the text of the new one is gone" "for the new one"

# A list of files has the names of this machine, but the agent works on another one.
touch "$HOME/roam-local.txt"; peer file roam-far.txt
for text in "@$HOME/roam-lo" '@~/roam-lo' "see $HOME/roam-lo" "/name $HOME/roam-lo" '/name @~/roam-lo'; do
	key "$text"; until_ok has "${text: -12}"; sleep 0.7; key Tab; sleep 0.7
	hasnt "roam-local"; result $? "no local file for '$text' and Tab" 20
	key C-u; gone "the editor is empty" "roam-lo"
done
key 'read @roam-f'; see "@: the list has a file of Roam" "→ roam-far.txt"
key Tab; until_ok typed 'read @roam-far.txt'; result $? "@: Tab takes the name" 20
key C-u; gone "the editor is empty" "roam-far"
key '/mod'; see "/: the list of commands" "→ model"; key Escape; gone "/: the list closes" "→ model"; key C-u

state=$(peer state)
key '/settings' Enter; refused /settings "Not in pi-roam yet: /settings"
key '/clone' Enter; refused /clone "This server has no fork."
key '/skill:nope' Enter; refused "/skill: with an unknown name" 'Roam has no skill "nope".'; key C-u
run '!ls /'; refused '!command without its part' "Not run: Start pi-roam-tui with --extension"; key C-u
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
key Escape; see "Esc: the notice" "Roam holds 2 withdrawn messages. Alt+Up takes them back."
gone "Esc: idle" "Working"
gone "Esc: no queued text on the screen, so not in the editor" "STEER TEXT"
hasnt "QUEUED TEXT"; result $? "Esc: the 2nd text is not there too"
peer returned 2; result $? "Esc: another client reads 2 withdrawn messages"
key 'after the stop' C-v; until_ok typed 'after the stop @image 1'; result $? "Ctrl+V: the image has a name in the text" 20
until_ok eval '(. "$CONN"; ls "$DATA_DIR"/../home/.local/share/pi/uploads/*/*-image.png) >/dev/null 2>&1'; result $? "Ctrl+V: Roam has the file"
[ -z "$(find "$work/tmp" -name "pi-clipboard-*")" ]; result $? "Ctrl+V: no file of the image stays on this machine"
sleep 0.5 # the answer to the upload
key Enter; see "the next prompt works" "FIVE: an answer after the stop."
hasnt "Working" || gone "idle again" "Working"
[ "$(peer users)" = "zero, sent before the terminal|first, typed here|third, from another client|run the slow tool|after the stop @image 1" ]
result $? "Roam has the prompts, without the 2 withdrawn texts"
key '/quit' Enter; see "quit" "EXIT 0"
calls=$(screen | grep -o 'local model calls = [0-9]*')
tm_end

[ "$calls" = "local model calls = 0" ]; result $? "no model call"
echo "$calls"

echo "== a start without a session id"
for answer in 9 ''; do
	start list; see "the list" "1. Renamed · "; has "2. for the new one · "; result $? "the list has both sessions" 20
	key "$answer" Enter; see "the answer '$answer': the program ends" "EXIT 1"; see "it says why" "This is not a number of the list."
	tm_end
done
start list; see "the list" "1. Renamed · "; key C-c; see "Ctrl+C in the list: the program ends" "EXIT 1"; tm_end
start list; see "the list" "1. Renamed · "; key 1 Enter; see "the session is drawn" "FIVE: an answer after the stop."
key '/quit' Enter; see "the id of the session at the exit" "Session: $(. "$CONN"; echo "$SESSION")"
tm_end

echo "== a lost connection"
# network: takes the network of the terminal away, or gives it back
network() { kill -USR2 "$server"; }
# The editor that Ctrl+G opens. It is open during a full cut and the new attach.
printf '#!/bin/sh\nprintf " from outside" >>"$1"\nsleep 3\n' >"$work/editor"; chmod +x "$work/editor"
export VISUAL="$work/editor"
# again <name>: a cut and a new attach. The notice of an old attach can still be on the screen.
again() { network; see "$1: the cut" "Trying again."; network; gone "$1: the new attach" "Trying again."; see "$1: the notice" "Connected again."; }
start; see "start again" "FIVE: an answer after the stop."

key 'a run in the cut' Enter; until_ok peer busy; see "a run" "Working"
again "a run that continues"; see "a run that continues: it shows again" "Working"
network; see "a run that ends in the cut: the cut" "Trying again."
peer stop; until_ok peer idle; result $? "a run that ends in the cut: Roam is idle"
network; gone "a run that ends in the cut: the new attach" "Trying again."
see "a run that ends in the cut: the notice" "Connected again."
gone "a run that ends in the cut: the screen is idle" "Working"
see "withdrawn messages: each new attach tells them" "Roam holds 2 withdrawn messages."
key M-Up; see "Alt+Up: the notice" "2 messages are in the editor again."
until_ok typed "STEER TEXT" && typed "QUEUED TEXT"; result $? "Alt+Up: the 2 texts are in the editor"
until_ok peer returned 0; result $? "Alt+Up: Roam does not have them any more"
key C-c; gone "the editor is empty" "QUEUED TEXT"

key 'my draft'; until_ok typed 'my draft'
network; see "a cut: the notice" "The connection to Roam is lost. Trying again."
key ' grows' Enter; see "Enter in the cut: refused" "No connection to Roam."
until_ok typed 'my draft grows'; result $? "Enter in the cut: the text is in the editor" 20
peer send "sent in the cut"; until_ok peer idle
network; gone "a new attach" "Trying again."; see "a new attach: the notice" "Connected again."
see "a new attach: it says again why the Enter did nothing" "an Enter or key in that time did nothing."
see "a new attach: the prompt of the cut is there" " sent in the cut"
until_ok typed 'my draft grows'; result $? "a new attach: the draft is in the editor" 20
gone "a new attach: idle" "Working"
for text in "FIVE: an answer after the stop." " sent in the cut"; do
	[ "$(tm capture-pane -p -S - -t demo | grep -cF "$text")" = 1 ]; result $? "a new attach: '$text' is there 1 time" 60
done
key Enter; until_ok peer said 'my draft grows'; result $? "a new attach: the next Enter comes to Roam" 20
until_ok peer idle; gone "idle after the answer" "Working"
again "the next cut"
key Up; until_ok typed 'my draft grows'; result $? "Up shows a prompt from before the cut" 20
key C-g; sleep 0.5; network; sleep 0.5; network # the editor is open for 3 s
until_ok typed 'my draft grows from outside'; result $? "a cut in the external editor: its text comes back" 20
gone "a cut in the external editor: the new attach" "Trying again."; see "a cut in the external editor: the notice" "Connected again."
key Enter; until_ok peer said 'my draft grows from outside'; result $? "a cut in the external editor: the next Enter comes to Roam" 20
until_ok peer idle; gone "idle before the lost answer" "Working"

# times <n>: how many times the text is on Roam
times() { [ "$(peer users | tr '|' '\n' | grep -cx 'sent one time')" = "$1" ]; }
kill -ALRM "$server"; key 'sent one time' Enter; until_ok times 1; result $? "a lost answer: Roam has the text"
key '/tree' Enter; see "a lost answer: the tree is open" "Session Tree"
network; sleep 0.5; network; gone "a lost answer: the new attach closes the tree" "Session Tree"
see "a lost answer: the notice" "Roam did not confirm 1 messages."
key Enter; see "Enter for the tree: it sends nothing" "Not sent:"
until_ok typed 'sent one time'; result $? "Enter for the tree: the text is in the editor" 20
until_ok peer idle; times 1; result $? "Enter for the tree: Roam has the text 1 time"
again "a text that is not sent yet"; see "a text that is not sent yet: the notice again" "Roam did not confirm 1 messages."
key Enter; see "the first Enter sends nothing" "Not sent:"
key Enter; until_ok times 2; result $? "the next Enter sends"
until_ok peer idle; gone "idle after the send" "Working"

network; see "the last cut" "The connection to Roam is lost. Trying again."
key Escape; see "Esc in the cut" "No connection to Roam."
key '/quit' Enter; see "/quit in the cut" "EXIT 0"
see "no model call in all these sessions" "local model calls = 0"
tm_end
network

start; see "start again" "SEVEN: the last answer."
until_ok typed 'run the tests'; result $? "the next message is in the editor" 20; hasnt "<next>"; result $? "its tag is not in the chat" 20
tm capture-pane -p -e -t demo | grep -qE $'r\e\\[(0;)?2mun the tests'; result $? "it is grey, and its first letter is under the cursor" 20
key Tab; key ' now'; until_ok typed 'run the tests now'; result $? "Tab takes it" 20
key C-u; until_ok typed 'run the tests'; result $? "after a delete it is there again" 20
key 'run t'; tm_grey() { tm capture-pane -p -e -t demo | grep -qE $'h\e\\[(0;)?2me tests'; }; until_ok tm_grey; result $? "letters that match keep the rest" 20
key C-u
key 'not sent yet'; until_ok typed 'not sent yet'
kill -HUP "$server"
see "a refusal of Roam: the program ends" "EXIT 1"
see "a refusal of Roam: it says why" "Roam closed the connection. Check --url and PI_ROAM_TOKEN."
see "a refusal of Roam: the draft is in the print" "$PRINT"
tm_end
kill "$server"; wait "$server" 2>/dev/null; server=

echo "== the user's keys (--pi-dir)"
# His real keys. The rest of the folder must not come here.
his=$work/his; mkdir -p "$his/extensions"; cp ../../../pi/.pi/agent/keybindings.json "$his"
echo "import { writeFileSync } from 'node:fs'; export default () => writeFileSync('$work/ran', '');" >"$his/extensions/his.mjs"
echo '{"providers":{"his":{"apiKey":"sk-false-key"}}}' >"$his/models.json"
echo "{\"hideThinkingBlock\":true,\"extensions\":[\"$his/extensions/his.mjs\"],\"packages\":[\"$his\"],\"apiKey\":\"sk-false-key\"}" >"$his/settings.json"
COMPACT_MS=20000 serve
peer send a; peer wait ONE:; peer send "long $(printf 'y %.0s' $(seq 60000))"; peer wait TWO:; peer send b; peer wait THREE:
ext="--pi-dir \"$his\""; start; see "history drawn" "THREE: the third answer."
key '/model faux-thinking' Enter; see "a model with levels" "thinking off"
key C-t; see "his Ctrl+T: the next level" "• minimal"
key C-l BTab C-p; sleep 1; has "• minimal" && hasnt "Select the model"; result $? "Ctrl+L, Shift+Tab and Ctrl+P: nothing" 20
hasnt "Not in pi-roam yet"; result $? "Ctrl+P: no refusal" 20
tm send-keys -t demo -l $'\e[108;6u'; see "his Ctrl+Shift+L: the list of models" "Select the model"; key Escape; gone "the list closes" "Select the model"
peer compact & compact=$!
see "a compaction of another client" "Roam compacts the conversation."; key Escape; see "Esc cancels it" "A compaction on Roam ended without a summary."
wait "$compact"; result $? "the other client gets its answer"
hasnt "Session Tree"; result $? "that Esc does not count for the tree" 20
agent=$(ls -d "$work/tmp/$(screen | grep -o 'pi-roam-tui-[A-Za-z0-9]*' | tail -1)/agent")
[ -s "$agent/keybindings.json" ] && ! grep -rqs -e sk-false-key -e his "$agent" && [ ! -e "$work/ran" ]; result $? "nothing else of his folder is here"
key '/quit' Enter; see "quit" "EXIT 0"; tm_end
# With his keys, no key shows the thinking. This key tells the state at the start.
echo '{"app.thinking.toggle":["ctrl+y"]}' >"$his/keybindings.json"
start; see "history drawn" "THREE: the third answer."; key C-y; see "the thinking was hidden" "Thinking blocks: visible"
key '/quit' Enter; see "quit" "EXIT 0"; tm_end; ext=
start; see "history drawn" "THREE: the third answer."; key C-t; see "without --pi-dir it was visible" "Thinking blocks: hidden"
key '/quit' Enter; see "quit" "EXIT 0"; tm_end
ext="--pi-dir $work/none"; start; see "a wrong folder: the program ends" "EXIT 1"; see "it says why" "No keybindings.json and no settings.json in"; tm_end; ext=
kill "$server"; wait "$server" 2>/dev/null; server=

echo "== a server with the tree plugin"
# users <texts>: the prompts of the active branch on Roam
users() { [ "$(peer users)" = "$1" ]; }
serve tree
for text in "zero:ONE:" "first:TWO:" "second:THREE:"; do peer send "${text%%:*}"; peer wait "${text#*:}"; done
start; see "history drawn" "THREE: the third answer."
# no: the answer to pi's question after a select
no() { until_ok has "Summarize branch?"; key Enter; gone "'No summary' closes the question" "Summarize branch?"; }
key '/tree' Enter; see "tree drawn" "Session Tree"
key Up Enter; see "pi's question after a select" "Summarize with custom prompt"; no; gone "select of an old prompt: the text after it is gone" "THREE:"
until_ok typed second; result $? "select of an old prompt: it is in the editor" 20
users "zero|first"; result $? "select of an old prompt: the session moved"
key ' again' Enter; see "the answer on the new branch" "THREE: the third answer."
gone "the new branch is idle" "Working"
users "zero|first|second again"; result $? "the new branch has the new prompt"
key Up; until_ok typed 'second again'; result $? "Up shows the prompt of this branch" 20
key C-c
# pick <text>: /tree, a search for the text, and a select of its last row. Capitals are commands of the tree. go: without a summary
go() { pick "$1"; no; }
pick() { key '/tree' Enter; until_ok has "Session Tree"; key "$1"; until_ok has "search: $1"; key Enter; gone "/tree, select '$1'" "Session Tree"; }
go two; gone "select of an old answer: the text after it is gone" "THREE:"
users "zero|first"; result $? "select of an old answer: the session moved"
typed second; [ $? = 1 ]; result $? "select of an old answer: the editor is empty" 20
go three; see "way back: the branch left is drawn" "THREE: the third answer."
users "zero|first|second again"; result $? "way back: the session moved"

pick two; until_ok has "Summarize branch?"; key Down Enter; see "a summary: Roam makes it" "Roam summarizes the branch that you left."
see "a summary: pi's own row" "Branch summary"; users "zero|first"; result $? "a summary: it is no prompt"
key C-o; see "a summary: its text" "SUMMARY"; key C-o
key 'after it' Enter; see "a summary: the next answer" "THREE: the third answer."; gone "a summary: idle" "Working"
go again; users "zero|first"; result $? "a summary: the branch left is still there"; key C-c
go three; users "zero|first|after it"; result $? "a summary: the way back to it"; see "a summary: it is drawn from the history" "Branch summary"

key 'run the slow tool' Enter; until_ok peer busy; result $? "the slow tool runs"
key 'QUEUED TEXT' Enter; see "text queued" "Steering: QUEUED TEXT"
go two; gone "select in a run: the run is not on the screen" "run the slow tool"
users "zero|first"; result $? "select in a run: the session moved"
hasnt "Working"; result $? "select in a run: idle" 20
see "select in a run: the notice" '1 withdrawn messages of another branch: "QUEUED TEXT"'

peer stray "a stray text"; see "text for another branch: the notice" 'another branch of this session: "a stray text"'
key '/fork' Enter; see "/fork: the list of prompts" "Fork from Message"
old=$(peer users); key Up; key Up; key Up; key Enter
see "/fork: pi tells it" "Forked to new session"; see "/fork: the name of the copy" "• Demo (fork)"
until_ok typed 'second again'; result $? "/fork: the prompt is in the editor" 20
hasnt "THREE:"; result $? "/fork: the copy ends before the prompt" 20
key ' in the copy' Enter; see "/fork: the answer in the copy" "THREE: the third answer."; gone "/fork: the copy is idle" "Working"
[ "$(peer users)" = "$old" ]; result $? "/fork: the old session did not change"
key '/clone' Enter; see "/clone: pi tells it" "Cloned to new session"; see "/clone: the copy is drawn" "second again in the copy"

key '/tree' Enter; until_ok has "Session Tree"; key Up Enter; until_ok has "Summarize branch?"; again "a cut in the question"
see "a cut in the question: it comes again" "Summarize with custom prompt"; no; sleep 1
typed 'second again in the copy' && hasnt "Working"; result $? "a cut in the question: the Enter for it did not send the old prompt" 20; key C-c

key '/quit' Enter; see "quit" "EXIT 0"
see "no model call" "local model calls = 0"
tm_end

start reader; see "a reader: the history is drawn" "TWO: the second answer."
state=$(peer state); key 'not allowed' Enter; refused "a reader sends" "you may only read this session"
tm_end

start; see "attach again: the active branch" "TWO: the second answer."
key 'not sent yet'; until_ok typed 'not sent yet'
peer move; see "move by another client: the program ends" "EXIT 1"
see "move by another client: it says why" "Another client moved the session. Start again."
see "move by another client: the draft is in the print" "$PRINT"
tm_end
kill "$server"; wait "$server" 2>/dev/null; server=

echo "== the command of the README: the terminal with all its parts"
serve ext
# As it is there, but for the address and the file with the token. Node 26 is already here.
sed -n '/^PI_ROAM_TOKEN=.* mise x node@26 -- node tui/,/^```/p' ../../README.md | sed '/^```/d; s/^PI_ROAM_TOKEN=.* mise x node@26 -- //; s|wss://<server>/chord|"$URL"|' >"$work/readme"
for part in ../../ext/terminal/*.ts; do grep -q '^export default' "$part" || continue; grep -qF "ext/terminal/${part##*/}" "$work/readme"; result $? "the README has the part ${part##*/}"; done
until_ok tm new-session -d -s demo -x 110 -y 50 "sh -c 'set -a; . \"$CONN\"; TMPDIR=\"$work/tmp\"; cd ../..; . \"$work/readme\"'; echo EXIT \$?; exec cat"
see "the list of sessions" "1"; key 1 Enter; see "its screen" "faux-1"
key '/tod'; see "omp.ts is there" "→ todo"; key Escape; gone "its list closes" "→ todo"; key C-u; gone "the editor is empty again" "/tod"
key '/cc' Enter; see "cc.ts is there" "No secrets."
run '!echo HELLO-$((6*7)); pwd'; see "!command runs" "HELLO-42"
peer wait "HELLO-42"; result $? "its output is in the session"
run '!echo START-$((6*7)); sleep 60'; see "the output comes live" "START-42"
key Escape; see "Esc stops the command" "(cancelled)"
key 'what did I run?' Enter; see "the model answers" "ONE: the first answer."
run '!!echo HIDDEN-$((6*7))'; see "!!command runs" "HIDDEN-42"
{ echo "!touch $work/pasted"; seq 12; } | tm load-buffer -; tm paste-buffer -p -t demo; see "a large paste shows no !" "[paste #1 +"
key Enter; peer wait "message: !touch $work/pasted"; result $? "it goes to the agent as a message"
[ ! -e "$work/pasted" ]; result $? "and it does not run"
tm resize-window -t demo -x 110 -y 24
{ echo "!touch $work/hidden"; seq 6; } | tm load-buffer -; tm paste-buffer -p -t demo; see "24 rows: 8 pasted lines hide the !" "↑ 1 more"
key Enter; see "Enter tells it" "Not run: the start of this command was not on the screen."
[ ! -e "$work/hidden" ]; result $? "and does not run it"
until_ok eval 'key Up; typed "!touch $work/hidden"'; result $? "Up shows the !, and the text is still there" 24
key Enter; until_ok test -e "$work/hidden"; result $? "now Enter runs it"
tm resize-window -t demo -x 110 -y 50
key '/quit' Enter; see "quit" "EXIT 0"; see "no model call" "local model calls = 0"
tm_end
kill "$server"; wait "$server" 2>/dev/null; server=

echo "== the user's own footer.ts and tmux-attention.ts"
printf '#!/bin/sh\necho "$3" >>"%s/states"\n' "$work" >"$work/attention"; chmod +x "$work/attention"
export PI_TMUX_BIN="$work/attention"
for name in footer tmux-attention; do ext="$ext --extension ../../../pi/.pi/agent/extensions/$name.ts"; done
# states <words>: what tmux-attention.ts told tmux since the last call; its exact order
states() { until_ok eval '[ "$(tr "\n" " " <"$work/states")" = "'"$1"' " ]'; result $? "$2: tmux gets '$1'"; : >"$work/states"; }
serve
start; see "footer.ts: Roam's model" "faux-1"; see "the notice" "pi-roam keeps its editor. An extension shows less."
key 'mine' Enter; see "an own run" "ONE: the first answer."; states "start running done" "an own run"
peer send "of another client"; see "a run of another client" "TWO: the second answer."; states "running done" "a run of another client"
key '/quit' Enter; see "quit" "EXIT 0"; states "exit" "quit"
see "no model call" "local model calls = 0"
tm_end
start; see "start again" "TWO: the second answer."; kill -HUP "$server"; see "a refusal of Roam: the program ends" "EXIT 1"
states "start exit" "an end by the program"
exit $fail
