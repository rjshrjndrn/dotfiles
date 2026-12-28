#!/usr/bin/env bash
# Spec: on macOS, `mise dot apply` links the home packages as Stow did.
# - Only the known names come into $HOME. Junk, docs and tests stay in the repo.
# - The directories that take new files are 1 link each.
# - A second apply changes nothing.
# Uses a temp HOME with a copy of the tracked files; the real home is not touched. No network.
set -u
[ "$(uname -s)" = Darwin ] || { echo "skip: macOS only"; exit 0; }
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MISE="$HOME/.local/bin/mise" # the Homebrew mise can be too old for `mise dot`
T="$(mktemp -d /tmp/dotfiles-test.XXXXXX)"
trap 'rm -rf "$T"' EXIT
fails=0
check() { [ "$2" = "$3" ] || { echo "FAIL: $1: want [$2] got [$3]"; fails=$((fails + 1)); }; }
m() { (cd "$T" && env -i HOME="$T" PATH=/usr/bin:/bin "$MISE" "$@" 2>&1); }

PKGS="git karabinar kitty lazygit mise omp pi starship tmux wezterm yolobox zsh"
mkdir -p "$T/dotfiles" "$T/.config"
# shellcheck disable=SC2086
(cd "$ROOT" && git ls-files -z --cached --others --exclude-standard -- $PKGS |
	while IFS= read -r -d '' f; do case "$f" in */node_modules/*) ;; *) [ -L "$f" ] || [ -f "$f" ] && printf '%s\0' "$f" ;; esac; done |
	tar --null -T - -cf -) | tar -xf - -C "$T/dotfiles"
ln -s ../dotfiles/mise/.config/mise "$T/.config/mise"

# junk that Stow skips, in each package
for p in $PKGS; do
	d="$T/dotfiles/$p"
	mkdir -p "$d/node_modules" "$d/tests"
	touch "$d/.DS_Store" "$d/.gitignore" "$d/README.md" "$d/LICENSE" "$d/AGENTS.md" "$d/junk~" "$d/node_modules/x" "$d/tests/x"
done
touch "$T/.DS_Store"

out="$(m dot apply -y)"
check "first apply" 0 "$?"
m dot status --missing >/dev/null
check "status after apply" 0 "$?"

check "names in home" \
	".DS_Store .agents .aliases .antigen_plugins.sh .completions.sh .config .exports.sh .gitaliases .gitconfig .gitignore_global .key_bindings.sh .local .omp .pi .tmux.conf .zshrc dotfiles" \
	"$(ls -A "$T" | grep -vx Library | LC_ALL=C sort | xargs)"
check "junk links below home" "" \
	"$(cd "$T" && find . -path ./dotfiles -prune -o -type l \( -name .gitignore -o -name '*~' -o -name .DS_Store -o -name .stow-local-ignore -o -path '*/node_modules/*' \) -print)"
for d in .config/lazygit .config/mise .config/wezterm .config/yolobox .pi/agent/adhoc-commands-lib; do
	check "$d is 1 link" yes "$([ -L "$T/$d" ] && [ -d "$T/$d" ] && echo yes)"
done
check "links are relative, as in Stow" "dotfiles/zsh/.zshrc" "$(readlink "$T/.zshrc")"
check "second apply" "mise files: all files are applied" "$(m dot apply -y)"

[ "$fails" = 0 ] && echo "ok" || { echo "$out" | tail -5; exit 1; }
