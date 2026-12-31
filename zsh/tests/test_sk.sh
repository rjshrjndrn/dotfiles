#!/usr/bin/env bash
# Spec: `sk <org>` loads the SSH keys of ssh/<org> from gopass into a new ssh-agent.
# `sk <org>/<key>` loads one key. A folder that is not in gopass still loads from ~/.cred.
# Uses real gopass and ssh-agent in a temp HOME; the real store is not touched.
set -u
ALIASES="$(cd "$(dirname "$0")/.." && pwd)/.aliases"
GOPASS_BIN="$(mise which gopass 2>/dev/null || command -v gopass)"
T="$(mktemp -d /tmp/sk-test.XXXXXX)"
export HOME="$T" GOPASS_HOMEDIR="$T" XDG_RUNTIME_DIR="$T/run" GOPASS_NO_NOTIFY=true GOPASS_AGE_PASSWORD=1234
export PATH="$(dirname "$GOPASS_BIN"):$PATH"
trap 'rm -rf "$T"' EXIT
fails=0
check() { [ "$2" = "$3" ] || { echo "FAIL: $1: want [$2] got [$3]"; fails=$((fails + 1)); }; }

mkdir -p "$T/run" "$T/.cred/curr"
mkdir -p "$HOME/.local/bin" && ln -s "$(cd "$(dirname "$0")/../.." && pwd)/git/.local/bin/gopass-cat" "$HOME/.local/bin/"
git config --global user.name t && git config --global user.email t@t
gopass config age.agent-enabled false >/dev/null
gopass age identities keygen </dev/null >/dev/null 2>&1
gopass --yes init --crypto age --path "$T/store" \
	"$(gopass age identities </dev/null 2>/dev/null | grep -o 'age1[a-z0-9]*' | head -1)" </dev/null >/dev/null 2>&1
for k in asayer/efs asayer/ec2 asayer2/other; do
	ssh-keygen -q -t ed25519 -N '' -C "$k" -f "$T/key"
	gopass cat "ssh/$k" <"$T/key" >/dev/null 2>&1
	rm "$T/key" "$T/key.pub"
done
ssh-keygen -q -t ed25519 -N '' -C curr/git -f "$T/.cred/curr/git.pem"

# run <zsh code>: run it with sk defined, on a tty, as in a terminal
sed -n '/^function sk() {/,/^}/p' "$ALIASES" >"$T/sk.zsh"
run() {
	python3 -c 'import os,pty,sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))' \
		zsh -f -c "source $T/sk.zsh; $1; ssh-agent -k >/dev/null" </dev/null >/dev/null 2>&1
}
# notty <zsh code>: the same, with no terminal, as in a command that pi runs
notty() {
	python3 -c 'import subprocess,sys; subprocess.run(sys.argv[1:], start_new_session=True)' \
		zsh -f -c "source $T/sk.zsh; $1; ssh-agent -k >/dev/null" </dev/null >/dev/null 2>&1
}
loaded() {
	rm -f "$T/out"
	run "$1; ssh-add -l > $T/out"
	awk '{print $3}' "$T/out" | sort | xargs
}

check "folder loads all its keys" "asayer/ec2 asayer/efs" "$(loaded 'sk asayer')"
check "one key" "asayer/efs" "$(loaded 'sk asayer/efs')"
check "default falls back to ~/.cred/curr" "curr/git" "$(loaded 'sk')"

notty "sk asayer/efs; ssh-add -l > $T/out"
check "no terminal: the key loads" "asayer/efs" "$(awk '{print $3}' "$T/out")"

before="$(gopass cat ssh/asayer/efs </dev/null 2>/dev/null | shasum)"
run 'echo junk | sk asayer/efs'
check "piped input does not overwrite a key" "$before" "$(gopass cat ssh/asayer/efs </dev/null 2>/dev/null | shasum)"

run "GOPASS_AGE_PASSWORD=9999 sk asayer; echo \$? > $T/rc"
check "wrong PIN fails" "1" "$(cat "$T/rc")"

[ "$fails" -eq 0 ] && echo "sk: all tests passed"
exit "$fails"
