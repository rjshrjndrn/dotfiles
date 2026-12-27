#!/bin/bash
# acm on pi's terminal, in a private tmux: its messages, its silent entries, /acm-prune, /tree, /fork, a handoff.
# acm-page.mjs has the web page, and the 2 screens at the same time. exit 1 on a FAIL.
. "$(dirname "$0")/screen.sh" || exit 1
program=acm-serve.ts

# tall: a window that shows the whole session, so that a text can be counted
tall() { until_ok tm resize-window -t demo -x 110 -y 400; }
rows() { screen | sed 's/^ //; s/ *$//'; }
# times <n> <text>: n rows are this text and no more. starts: n rows start with it
times() { [ "$(rows | grep -cxF -- "$2")" = "$1" ]; }
starts() { [ "$(rows | grep -c -- "^$2")" = "$1" ]; }
once() { until_ok times 1 "$2"; result $? "$1" 40; }
# last <jq filter>: a test of the texts in the last request to the model
last() { (. "$CONN"; tail -1 "$REQUESTS" | jq -e '[.messages[] | .content | if type == "string" then . else map(.text // "") | join("") end] | '"$1") >/dev/null; }
# asked <n>: n requests end with the ask, and none with the words of the command
asked() { (. "$CONN"; jq -se '[.[] | select(.at == "request") | .messages[-1].content | if type == "string" then . else map(.text // "") | join("") end] | (map(select(endswith("'"$END"'"))) | length == '"$1"') and all(endswith("/acm-prune") | not)' "$REQUESTS") >/dev/null; }
# prompt <text> <answer>: the person sends the text, and the run ends
prompt() { key "$1" Enter; see "'$1': the run ends with its answer" "$2"; gone "'$1': idle" "Working"; }
# no_others: 4 presses of Up give no text of acm. The editor has no space before a text, the transcript has one
no_others() { local r=0 _; for _ in 1 2 3 4; do key Up; sleep 0.5; ! screen | grep -qE '^(Compact this session now|\[acm slide\])' || r=1; done; return $r; }
kinds() { [ "$(peer kinds acm.)" = "$1" ]; }
ASK="Compact this session now. Do NOT ask for confirmation." END="6. If you were in the middle of a task, resume it."

serve
start; see "the terminal is there" "• Demo"; tall
prompt "KEEP the blue door" "ONE: a blue door."
prompt "COUNT the lines" "TWO: 2000 lines."

echo "== 1. the ask and the slide note"
once "1: the ask is there 1 time" "$ASK"; once "1: the ask is there to its end" "$END"
until_ok starts 1 '\[acm slide\] The entries before'; result $? "1: the slide note is there 1 time" 40
kinds "acm.ask 1, acm.briefing 1, acm.pin 1, acm.slide 1"; result $? "1: Roam has 1 ask, 1 pin and 1 slide"
asked 1; result $? "1: 1 request has the ask as its newest message"
echo "== 2. the messages before the slide"
old=("KEEP the blue door" "ONE: a blue door." "COUNT the lines" "\$ echo WORK" "$ASK" "TWO: 2000 lines.")
for text in "${old[@]}"; do once "2: after the slide: '$text'" "$text"; done
last 'any(startswith("[acm slide]")) and all(startswith("ONE:") | not)'; result $? "2: the model does not have them any more"

echo "== 3. the silent entries"
prompt "clear it" "THREE: cleared."
kinds "acm.ask 1, acm.briefing 1, acm.clear 1, acm.pin 1, acm.slide 1"; result $? "3: Roam has a pin, a clear and a briefing"
last 'any(contains("The door is oak"))'; result $? "3: the model has the note of the briefing"
for text in "The door is oak" "roamtui.ext.acm" "acm.pin" "acm.clear" "acm.briefing" '"add"' "extension:"; do hasnt "$text"; result $? "3: not on the screen: '$text'" 40; done
once "3: the text after them is there" "THREE: cleared."
before=$(rows | sed -n '/KEEP the blue door/,/THREE: cleared/p' | grep -v '^Took ')
tm_end; start; see "2: a new attach" "THREE: cleared."; tall; once "2: a new attach is complete" "THREE: cleared."
for text in "${old[@]}"; do once "2: after a new attach: '$text'" "$text"; done
until_ok starts 1 '\[acm slide\] The entries before'; result $? "2: after a new attach: the slide note is there 1 time" 40
[ "$(rows | sed -n '/KEEP the blue door/,/THREE: cleared/p' | grep -v '^Took ')" = "$before" ]; result $? "2: after a new attach: the same rows in the same order"

key Up; until_ok typed "clear it"; result $? "1: after a new attach: Up gives his newest text" 40; key C-c; sleep 0.5
no_others; result $? "1: after a new attach: Up never gives the ask or the slide note" 60
typed "KEEP the blue door"; result $? "1: after a new attach: the last text of Up is his first one" 60; key C-c; sleep 0.5

echo "== 4. /acm-prune"
prompt "/acm-prune" "FOUR: pruned."
once "4: the command is there as he typed it" "/acm-prune"; times 1 "$ASK"; result $? "4: no second ask on the screen"
asked 2; result $? "4: the model gets the ask, not the word /acm-prune"
kinds "acm.ask 1, acm.briefing 1, acm.clear 1, acm.pin 2, acm.slide 2"; result $? "4: 1 Enter made a pin and a slide"
last 'map(select(startswith("[pinned:8 user]"))) | length == 1'; result $? "4: the pin is in the request 1 time"

echo "== 8. a handoff, then a slide"
prompt "hand it off" "FIVE: from the note."
prompt "the next question" "SIX: after the slide."
once "8: the note is on the screen 1 time" "THE NOTE: paint the door"
last 'map(select(test("^\\[carried:[0-9]+ user\\]\nTHE NOTE: paint the door$"))) | length == 1'; result $? "8: the model has the note 1 time"
for text in "COUNT the lines" "clear it" "hand it off" "the next question"; do last 'map(select(startswith("[carried:") and endswith("\n'"$text"'"))) | length == 1'; result $? "8: the model has the question '$text' 1 time"; done
last 'map(select(startswith("[pinned:8 user]"))) | length == 1'; result $? "8: the model has the pin 1 time"

echo "== 5. /tree"
no() { until_ok has "Summarize branch?"; key Enter; gone "5: 'No summary' closes the question" "Summarize branch?"; }
key '/tree' Enter; see "5: the tree is there" "Session Tree"
for text in "user: KEEP the blue door" "[acm_slide: " "assistant: SIX: after the slide."; do has "$text"; result $? "5: the tree has '$text'" 60; done
[ -z "$OUT" ] || rows >"$OUT/tree.txt"
key 'blue door'; see "5: a search" "search: blue door"; sleep 0.5; key Up Up Up Up; [ -z "$OUT" ] || rows >"$OUT/tree-search.txt"
key C-c; key Escape; gone "5: the tree closes" "Session Tree"
key '/tree' Enter; until_ok has "Session Tree"; key 'one:'; until_ok has "search: one:"; key Enter; no
gone "5: a move to a place before the slide: the text after it is gone" "TWO: 2000 lines."; once "5: the text before it is there" "ONE: a blue door."
hasnt "[acm slide]"; result $? "5: no slide note there" 40
# The faux model starts its script again there.
key 'on the old place' Enter; until_ok times 2 "ONE: a blue door."; result $? "5: the next answer comes there" 40; gone "5: idle there" "Working"
last 'any(contains("ONE: a blue door.")) and all(startswith("[acm slide]") | not)'; result $? "5: there the model has the old messages, and no slide"
key '/tree' Enter; until_ok has "Session Tree"; key 'six:'; until_ok has "search: six:"; key Enter; no
see "5: the way back" "SIX: after the slide."
until_ok starts 3 '\[acm slide\] The entries before'; result $? "5: the way back: the 3 slide notes are there" 40
for text in "${old[@]}"; do once "5: the way back: '$text'" "$text"; done
no_others; result $? "5: the way back: Up never gives the ask or a slide note" 60; key C-c; sleep 0.5

echo "== 6. /fork"
key '/fork' Enter; see "6: the list of prompts" "Fork from Message"; sleep 0.5; [ -z "$OUT" ] || screen >"$OUT/fork.txt"
key Up Up; key Enter # over the prompt of the other branch and the slide note
see "6: the copy is open" "Forked to new session"; until_ok typed 'the next question'; result $? "6: the prompt is in the editor" 40
[ -z "$OUT" ] || screen >"$OUT/copy.txt"
tall; once "6: the copy shows the old question" "KEEP the blue door"; hasnt "<sender"; result $? "6: the copy shows no tag of Roam" 40
key Enter; see "6: the first answer in the copy" "SEVEN: "; gone "6: the copy is idle" "Working"
last 'any(contains("KEEP the blue door")) and any(contains("THE NOTE: paint the door")) and any(endswith("the next question"))'; result $? "6: the model has the pin, the note and the question there"

key '/quit' Enter; see "quit" "EXIT 0"; see "no model call of the terminal" "local model calls = 0"
exit $fail
