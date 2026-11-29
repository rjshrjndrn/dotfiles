#!/usr/bin/env zsh
# Tests for gwa completion in zsh/.completions.sh. Run: zsh zsh/tests/gwa-completion.test.zsh
emulate -L zsh

zdir=${0:A:h:h}
eval "$(sed -n '/^_gwa_refs()/,/^}/p' "$zdir/.completions.sh")"

fails=0
check() { # check <description> <command...>
  local desc=$1; shift
  if "$@" >/dev/null 2>&1; then echo "ok   $desc"; else echo "FAIL $desc"; fails=$((fails + 1)); fi
}
not() { ! "$@" }
has() { grep -qx -- "$1" <<<"$out" }
count() { test "$(grep -c -- "^$1:" <<<"$out")" = "$2" }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
g() { git -c init.defaultBranch=main "$@" -q }
g init --bare "$tmp/origin.git"
g init --bare "$tmp/nh.git"
g clone "$tmp/origin.git" "$tmp/seed" 2>/dev/null
( cd "$tmp/seed" && git commit -q --allow-empty -m init && git push -q origin main 2>/dev/null &&
  for b in remote-only dev-x; do git push -q origin main:$b 2>/dev/null; done &&
  git push -q "$tmp/nh.git" main:work 2>/dev/null )
g clone "$tmp/origin.git" "$tmp/repo" 2>/dev/null
cd "$tmp/repo"
git remote add nh "$tmp/nh.git" && git fetch -q nh
git branch local-only && git branch dev && git tag v1.0
git worktree add -q "$tmp/wt-dev" dev

out=$(_gwa_refs)
check "remote HEAD pointer not offered (F1)" not grep -q '^HEAD' <<<"$out"
check "local branch described as local (F2)" has 'local-only:local'
check "origin-only branch described as origin (F2)" has 'remote-only:origin'
check "branch in a worktree excluded" not grep -q '^dev:' <<<"$out"
check "checked-out main excluded, local and origin" count main 0
check "branch containing a worktree name kept (F3)" has 'dev-x:origin'
check "other-remote branch not offered as a name (F4)" not grep -qE '^(nh/)?work:' <<<"$out"
check "tags offered (F6)" has 'v1.0:tag'

# e2e: real shell, gwa -r TAB TAB lists remote refs incl. other remotes
if command -v tmux >/dev/null; then
  zd=$(mktemp -d); ln -s "$zdir/.zshrc" "$zd/.zshrc"
  sock=gwa-$$
  tmux -L $sock new-session -d -x 120 -y 30 -c "$tmp/repo" "ZDOTDIR=$zd zsh -i"; sleep 3
  tmux -L $sock send-keys 'gwa -r ' Tab; sleep 0.5; tmux -L $sock send-keys Tab; sleep 1.5
  screen=$(tmux -L $sock capture-pane -p)
  tmux -L $sock kill-server; rm -rf "$zd"
  check "gwa -r TAB TAB offers full remote refs (F5)" grep -q 'origin/remote-only' <<<"$screen"
  check "gwa -r TAB TAB offers other remotes (F5)" grep -q 'nh/work' <<<"$screen"
  check "gwa -r does not offer local-only branches (F5)" not grep -q 'local-only' <<<"$screen"
  check "gwa -r does not offer remote HEAD (F5)" not grep -q '/HEAD' <<<"$screen"
fi

(( fails == 0 )) && echo "all passed" || { echo "$fails failed"; exit 1; }
