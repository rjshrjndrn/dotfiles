#!/usr/bin/env bash
# Spec: `kk <name>` loads the kubeconfig kube/<name> from gopass for this shell only.
# It uses a private temp file, which goes away when the shell closes.
# Tab completes names for kk and sk, and needs no PIN.
# Uses real gopass and kubectl in a temp HOME; the real store is not touched.
set -u
ZSH_DIR="$(cd "$(dirname "$0")/.." && pwd)"
GOPASS_BIN="$(mise which gopass 2>/dev/null || command -v gopass)"
KUBECTL_BIN="$(mise which kubectl 2>/dev/null || command -v kubectl)"
T="$(mktemp -d /tmp/kk-test.XXXXXX)"
export HOME="$T" GOPASS_HOMEDIR="$T" XDG_RUNTIME_DIR="$T/run" TMPDIR="$T/tmp/" GOPASS_NO_NOTIFY=true GOPASS_AGE_PASSWORD=1234
export PATH="$(dirname "$GOPASS_BIN"):$(dirname "$KUBECTL_BIN"):$PATH"
unset KUBECONFIG
trap 'rm -rf "$T"' EXIT
fails=0
check() { [ "$2" = "$3" ] || { echo "FAIL: $1: want [$2] got [$3]"; fails=$((fails + 1)); }; }

mkdir -p "$T/run" "$T/tmp"
mkdir -p "$HOME/.local/bin" && ln -s "$(cd "$(dirname "$0")/../.." && pwd)/git/.local/bin/gopass-cat" "$HOME/.local/bin/"
git config --global user.name t && git config --global user.email t@t
gopass config age.agent-enabled false >/dev/null
gopass age identities keygen </dev/null >/dev/null 2>&1
gopass --yes init --crypto age --path "$T/store" \
	"$(gopass age identities </dev/null 2>/dev/null | grep -o 'age1[a-z0-9]*' | head -1)" </dev/null >/dev/null 2>&1
for n in org/dev org/stage; do
	printf 'apiVersion: v1\nkind: Config\ncurrent-context: %s\ncontexts: [{name: %s, context: {cluster: c, user: u}}]\n' "$n" "$n" |
		gopass cat "kube/$n" >/dev/null 2>&1
done
echo x | gopass cat ssh/org/key1 >/dev/null 2>&1

sed -n '/^# kk:/,/^add-zsh-hook zshexit _kk_clean/p' "$ZSH_DIR/.aliases" >"$T/kk.zsh"
sed -n '/^# Tab completion for kk and sk/,/^compdef _sk sk/p' "$ZSH_DIR/.completions.sh" >"$T/comp.zsh"

# shell: an interactive zsh on a tty that reads its input from stdin
shell() {
	python3 -c 'import pty,sys; pty.spawn(sys.argv[1:])' zsh -f -i >/dev/null 2>&1
}
# run <zsh code>: run it with kk defined, then close the shell
run() {
	printf 'source %s\n%s\n' "$T/kk.zsh" "$1" >"$T/cmd.zsh"
	rm -f "$T/out"
	{ echo "source $T/cmd.zsh; exit"; sleep 3; } | shell
}
# notty <zsh code>: the same, with no terminal, as in a command that pi runs
notty() {
	python3 -c 'import subprocess,sys; subprocess.run(sys.argv[1:], start_new_session=True)' \
		zsh -f -c "source $T/kk.zsh; $1" </dev/null >/dev/null 2>&1
}
out() { cat "$T/out" 2>/dev/null | xargs; }
left() { find "$T/tmp" -name 'kk.*' | wc -l | tr -d ' '; }

run "kk org/dev; { kubectl config current-context; kubectl config current-context; stat -c %a \$KUBECONFIG 2>/dev/null || stat -f %Lp \$KUBECONFIG; } > $T/out"
check "loads the config, many reads, private file" "org/dev org/dev 600" "$(out)"
check "file is gone after the shell closes" "0" "$(left)"

notty "kk org/dev; kubectl config current-context > $T/out"
check "no terminal: the config loads" "org/dev" "$(out)"

run "kk org/dev; kk org/stage; { kubectl config current-context; ls \$TMPDIR | grep -c '^kk'; } > $T/out"
check "second kk replaces the first" "org/stage 1" "$(out)"

run "kk org/dev; kk nope; { echo \$?; kubectl config current-context; } > $T/out"
check "unknown name fails and keeps the loaded config" "1 org/dev" "$(out)"

run "kk org/dev; GOPASS_AGE_PASSWORD=9999 kk org/stage; { echo \$?; kubectl config current-context; ls \$TMPDIR | grep -c '^kk'; } > $T/out"
check "wrong PIN fails and keeps the loaded config" "1 org/dev 1" "$(out)"

run "kk > $T/out"
check "no name lists the names" "org/dev org/stage" "$(out)"

touch "$T/tmp/kk.999999" "$T/tmp/kk.$$"
run "kk org/dev; ls \$TMPDIR | grep -E '^kk\\.(999999|$$)\$' > $T/out"
check "removes leftovers of closed shells only" "kk.$$" "$(out)"
rm -f "$T/tmp/kk.$$"

# complete <typed text>: press Tab after it, and show the argument the command gets
complete() {
	cat >"$T/cmd.zsh" <<-Z
		unset GOPASS_AGE_PASSWORD
		autoload -Uz compinit; compinit -D -u
		zstyle ':completion:*' matcher-list 'l:|=* r:|=*'
		source $T/comp.zsh
		kk() { print -r -- "\$1" >$T/out }; sk() { print -r -- "\$1" >$T/out }
	Z
	rm -f "$T/out"
	{ echo "source $T/cmd.zsh"; sleep 2; printf '%s\t' "$1"; sleep 1; printf '\n'; sleep 1; echo exit; sleep 1; } | shell
}
complete 'kk org/d'
check "Tab completes a kk name" "org/dev" "$(out)"
complete 'kk stag'
check "Tab finds a part of a kk name" "org/stage" "$(out)"
complete 'sk key'
check "Tab completes an sk key" "org/key1" "$(out)"
complete 'sk or'
check "Tab completes an sk folder first" "org" "$(out)"

[ "$fails" -eq 0 ] && echo "kk: all tests passed"
exit "$fails"
