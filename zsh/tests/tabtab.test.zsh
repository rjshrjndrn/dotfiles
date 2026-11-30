#!/usr/bin/env zsh
# Tests for TAB TAB -> inline picker in zsh/.completions.sh. Run: zsh zsh/tests/tabtab.test.zsh
emulate -L zsh

zdir=${0:A:h:h}
fails=0
not() { ! "$@" }
check() { # check <description> <command...>
  local desc=$1; shift
  if "$@" >/dev/null 2>&1; then echo "ok   $desc"; else echo "FAIL $desc"; fails=$((fails + 1)); fi
}

# unit: dispatch on the previous widget
eval "$(sed -n '/^tab-tab()/,/^}/p' "$zdir/.completions.sh")"
_tt_pick() { called=pick }
zle() { # stub: completion appends $insert to the buffer
  called=$1; [[ -o autolist ]] && listed=1 || listed=0
  [[ $1 == expand-or-complete ]] && { BUFFER+=$insert; CURSOR=${#BUFFER} }
}
insert= HISTNO=1 BUFFER= CURSOR=0
setopt autolist
LASTWIDGET=self-insert; called=; tab-tab 2>/dev/null
check "first TAB runs normal completion" test "$called" = expand-or-complete
# a list (and its "see all N possibilities?" prompt) would swallow the 2nd TAB
check "first TAB does not list matches" test "$listed" = 0
is_set() { [[ -o $1 ]] }
check "autolist restored after widget" is_set autolist
LASTWIDGET=tab-tab; called=; tab-tab 2>/dev/null
check "TAB right after TAB opens the picker" test "$called" = pick

# zsh-autosuggestions fires autosuggest-suggest after the 1st TAB edits the buffer
BUFFER='gwl ' CURSOR=4 insert=-  # 1st TAB inserts the shared '-' prefix
LASTWIDGET=self-insert; tab-tab 2>/dev/null
LASTWIDGET=autosuggest-suggest; called=; tab-tab 2>/dev/null
check "TAB after TAB + async autosuggest opens the picker" test "$called" = pick
BUFFER='gwl -x' CURSOR=6  # user typed, then suggestion fired
LASTWIDGET=autosuggest-suggest; called=; tab-tab 2>/dev/null
check "typing between TABs keeps normal completion" test "$called" = expand-or-complete
LASTWIDGET=tab-tab; called=; tab-tab 2>/dev/null  # 2nd TAB: picker
LASTWIDGET=tab-tab; called=; tab-tab 2>/dev/null  # TAB right after a pick
check "TAB after a pick is a fresh first TAB" test "$called" = expand-or-complete

# integration: real .zshrc, no fzf-tab, ^I bound to tab-tab last
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ln -s "$zdir/.zshrc" "$tmp/.zshrc"
out=$(ZDOTDIR=$tmp zsh -i -c 'bindkey -M viins "^I"; bindkey -M emacs "^I"; print ftb=${+widgets[fzf-tab-complete]}' 2>/dev/null)
check "fzf-tab plugin not loaded" grep -qx 'ftb=0' <<<"$out"
check "viins and emacs ^I bound to tab-tab" test "$(grep -cx '"^I" tab-tab' <<<"$out")" = 2

# e2e: real terminal via tmux
if command -v tmux >/dev/null; then
  sock=tabtab-$$
  mkdir "$tmp/files" && touch "$tmp/files/a b" "$tmp/files/ac"
  start() { tmux -L $sock new-session -d -x 120 -y 20 -c "$tmp/files" "ZDOTDIR=$tmp zsh -i"; sleep 3
            # leading space + fc -p: keep test lines out of the real history file and autosuggest
            tmux -L $sock send-keys " fc -p; _tt() { local -a d=('alpha:first item' 'beta:second item' 'dev:exact' 'dev-x:longer' 'gamma:third item'); _describe thing d }; compdef _tt tt; _tt2() { local -a w=(zulu check-a check-b) d=('zulu -- zulu-desc' 'check-a -- ca-desc' 'check-b -- cb-desc'); compadd -l -d d -a w }; compdef _tt2 tt2; _tt3() { compadd -S / -- pi pi zsh pi }; compdef _tt3 tt3; _tt4() { local expl; _wanted files expl 'modified file' compadd fone; _wanted heads expl 'local head' compadd hone; compadd bare }; compdef _tt4 tt4; clear" Enter; sleep 1 }
  keys() { tmux -L $sock send-keys "$@"; sleep 0.7 }
  screen() { tmux -L $sock capture-pane -p }
  line() { screen | grep '❯' | tail -1 }  # the real zsh prompt line
  row() { screen | grep -n '❯' | tail -1 | cut -d: -f1 }

  start
  keys 'tt ' Tab; keys Tab
  check "TAB TAB lists items with descriptions" grep -q 'first item' <<<"$(screen)"
  check "real prompt is prefilled with focused item" grep -q 'tt alpha$' <<<"$(line)"
  check "no second copy of the prompt (fzf UI gone)" not grep -q '│' <<<"$(screen)"
  keys Tab
  check "TAB cycles, prompt follows" grep -q 'tt beta$' <<<"$(line)"
  keys BTab
  check "Shift-TAB cycles back" grep -q 'tt alpha$' <<<"$(line)"
  keys Down
  check "Down arrow moves" grep -q 'tt beta$' <<<"$(line)"
  keys Up
  check "Up arrow moves" grep -q 'tt alpha$' <<<"$(line)"
  keys 'gam'
  check "typing fuzzy-filters the list" not grep -q 'second item' <<<"$(screen)"
  check "query is shown" grep -q '> gam' <<<"$(screen)"
  check "prompt follows the filter" grep -q 'tt gamma$' <<<"$(line)"
  keys BSpace BSpace BSpace
  check "Backspace widens the filter again" grep -q 'second item' <<<"$(screen)"
  keys 'gam' Enter
  check "Enter closes the list" not grep -q 'third item' <<<"$(screen)"
  check "Enter inserts the item" grep -q 'tt gamma$' <<<"$(line)"
  check "Enter does not run the command" test "$(screen | grep -c '❯')" = 1
  keys Tab
  check "single TAB after a pick does not open the picker" not grep -q 'first item' <<<"$(screen)"
  keys Tab
  check "TAB TAB opens the picker for the next arg" grep -q 'tt gamma alpha$' <<<"$(line)"
  keys Escape
  check "Esc closes the list" not grep -q 'first item' <<<"$(screen)"
  check "Esc restores the line" grep -q 'tt gamma$' <<<"$(line)"

  keys C-u 'tt ' Tab; keys Tab; keys 'beta'; keys Space; keys X
  check "Space accepts and types one space" grep -q 'tt beta X$' <<<"$(line)"
  keys C-u 'tt ' Tab; keys Tab; keys Tab; keys BSpace
  check "Backspace with empty query closes the picker" not grep -q 'first item' <<<"$(screen)"
  check "Backspace with empty query deletes a char from the arg" grep -q 'tt bet$' <<<"$(line)"
  keys C-u 'tt4 ' Tab
  check "single TAB shows no group headings" not grep -qE 'modified file|local head' <<<"$(screen)"
  keys Tab
  check "row shows completer's type label" grep -qE 'fone +modified file$' <<<"$(screen)"
  check "second group has its own label" grep -qE 'hone +local head$' <<<"$(screen)"
  check "untyped match shows no label" grep -qE '^  bare *$' <<<"$(screen)"
  keys 'head'
  check "typing filters by label" not grep -q 'fone' <<<"$(screen)"
  check "label-matched row kept" grep -q 'hone' <<<"$(screen)"
  keys Escape
  keys C-u 'tt3 ' Tab; keys Tab
  check "duplicate matches are shown once" grep -q '(2/2)' <<<"$(screen)"
  keys Escape
  keys C-u 'tt2 check' Tab; keys Tab
  check "descriptions follow the filtered matches" grep -q 'ca-desc' <<<"$(screen)"
  check "no description of a non-matching word" not grep -q 'zulu-desc' <<<"$(screen)"
  keys Escape
  keys C-u 'tt ' Tab; keys Tab; keys Tab; keys Tab; keys Enter
  check "picks dev exactly, not its sibling dev-x" grep -qE 'tt dev$' <<<"$(line)"
  keys C-u 'tt d' Tab; keys Tab
  check "typed prefix limits the list" not grep -q 'first item' <<<"$(screen)"
  check "descriptions belong to the prefixed items" grep -q 'dev-x *-- longer' <<<"$(screen)"
  keys Escape
  keys C-u 'ls ' Tab; keys Tab; keys Enter
  check "file with a space is inserted quoted" grep -qF 'ls a\ b' <<<"$(line)"
  keys C-u 'ls ./' Tab; keys Tab; keys 'ac'; keys Enter
  check "filtered pick after a quoted file inserts the pick" grep -qF 'ls ./ac' <<<"$(line)"

  # prompt at the bottom: the picker may push it up by its own rows only (5 items + query)
  keys C-u ' seq 40' Enter; before=$(row)
  keys 'tt ' Tab; keys Tab; keys Escape
  check "prompt at bottom moves at most the list height" test $(( before - $(row) )) -le 6
  tmux -L $sock kill-server; sleep 0.5

  # all matches share a '-' prefix, so the 1st TAB edits the line (autosuggest race)
  start
  keys 'gwl ' Tab; keys Tab
  check "gwl TAB TAB opens the picker" grep -qE 'gwl -[-a-z]+$' <<<"$(line)"
  tmux -L $sock kill-server
fi

(( fails == 0 )) && echo "all passed" || { echo "$fails failed"; exit 1; }
