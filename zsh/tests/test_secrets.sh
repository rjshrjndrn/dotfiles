#!/usr/bin/env bash
# Spec: shell secrets stay in gopass (files/shell.sh). A new shell has none of them.
# pi, opencode, claude and mise installs get only the variables that they need.
# Uses real gopass and stub tools in a temp HOME; the real store is not touched.
set -u
ALIASES="$(cd "$(dirname "$0")/.." && pwd)/.aliases"
GOPASS_BIN="$(mise which gopass 2>/dev/null || command -v gopass)"
T="$(mktemp -d /tmp/secrets-test.XXXXXX)"
export HOME="$T" GOPASS_HOMEDIR="$T" XDG_RUNTIME_DIR="$T/run" GOPASS_NO_NOTIFY=true GOPASS_AGE_PASSWORD=1234
export PATH="$T/bin:$(dirname "$GOPASS_BIN"):$PATH"
unset EXA_API_KEY CONTEXT7_API_KEY APCA_API_KEY_ID APCA_API_SECRET_KEY OPENCODE_API_KEY MISE_GITHUB_TOKEN CLOCKIFY_API_KEY
trap 'rm -rf "$T"' EXIT
SECRETS='^(EXA_API_KEY|CONTEXT7_API_KEY|APCA_API_KEY_ID|APCA_API_SECRET_KEY|OPENCODE_API_KEY|MISE_GITHUB_TOKEN|CLOCKIFY_API_KEY)='
fails=0
check() { [ "$2" = "$3" ] || { echo "FAIL: $1: want [$2] got [$3]"; fails=$((fails + 1)); }; }

mkdir -p "$T/run" "$T/bin"
mkdir -p "$HOME/.local/bin" && ln -s "$(cd "$(dirname "$0")/../.." && pwd)/git/.local/bin/gopass-cat" "$HOME/.local/bin/"
git config --global user.name t && git config --global user.email t@t
gopass config age.agent-enabled false >/dev/null
gopass age identities keygen </dev/null >/dev/null 2>&1
gopass --yes init --crypto age --path "$T/store" \
	"$(gopass age identities </dev/null 2>/dev/null | grep -o 'age1[a-z0-9]*' | head -1)" </dev/null >/dev/null 2>&1
printf 'export %s\n' EXA_API_KEY='"exa 1"' CONTEXT7_API_KEY=c7 APCA_API_KEY_ID=ap1 APCA_API_SECRET_KEY=ap2 \
	OPENCODE_API_KEY=oc MISE_GITHUB_TOKEN=gh CLOCKIFY_API_KEY=ck | gopass insert -m files/shell.sh >/dev/null 2>&1

# each stub writes its arguments, its stdin and the secrets it got
for c in pi opencode claude mise; do
	cat >"$T/bin/$c" <<-S
		#!/bin/sh
		{ echo "$c \$*"; [ -t 0 ] || cat; env | grep -E '$SECRETS' | sort; } >$T/out
		exit 7
	S
	chmod +x "$T/bin/$c"
done

sed -n '/^# Secrets for some tools/,/^# End of secrets/p' "$ALIASES" >"$T/secrets.zsh"
# run <zsh code>: run it on a tty, after `mise activate` has made its own mise function
run() {
	rm -f "$T/out"
	python3 -c 'import os,pty,sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))' \
		zsh -f -c "mise() { command mise \"\$@\" }; source $T/secrets.zsh; $1" </dev/null >/dev/null 2>&1
}
# notty <zsh code>: the same, with no terminal, as in a command that pi runs
notty() {
	python3 -c 'import subprocess,sys; subprocess.run(sys.argv[1:], start_new_session=True)' \
		zsh -f -c "source $T/secrets.zsh; $1" </dev/null >/dev/null 2>&1
}
out() { cat "$T/out" 2>/dev/null | xargs; }

run "env > $T/out"
check "a new shell has no secrets" 0 "$(grep -cE "$SECRETS" "$T/out")"
run "pi -r 'a b'; echo \$? > $T/rc"
check "pi gets its secrets and arguments" "pi -r a b APCA_API_KEY_ID=ap1 APCA_API_SECRET_KEY=ap2 CLOCKIFY_API_KEY=ck EXA_API_KEY=exa 1" "$(out)"
check "exit code comes back" 7 "$(cat "$T/rc")"
run "pi; env > $T/out"
check "nothing stays in the shell after pi" 0 "$(grep -cE '^(EXA|APCA|CLOCKIFY)_' "$T/out")"
run "echo piped | pi -p"
check "piped input goes to the tool" "pi -p piped APCA_API_KEY_ID=ap1 APCA_API_SECRET_KEY=ap2 CLOCKIFY_API_KEY=ck EXA_API_KEY=exa 1" "$(out)"
run "opencode"
check "opencode gets its secrets" "opencode CONTEXT7_API_KEY=c7 EXA_API_KEY=exa 1 OPENCODE_API_KEY=oc" "$(out)"
run "claude"
check "claude gets its secrets" "claude CONTEXT7_API_KEY=c7 EXA_API_KEY=exa 1" "$(out)"
rm -f "$T/out"; notty "claude"
check "no terminal: the tool gets its secrets" "claude CONTEXT7_API_KEY=c7 EXA_API_KEY=exa 1" "$(out)"
for c in install upgrade up use; do
	run "mise $c x"
	check "mise $c gets only the GitHub token" "mise $c x MISE_GITHUB_TOKEN=gh" "$(out)"
done
run "mise ls"
check "other mise commands get no secret" "mise ls" "$(out)"

run "source $T/secrets.zsh; mise ls"
check "it is safe to load ~/.aliases again" "mise ls" "$(out)"

# one new line in the table is enough for a new tool
sed 's/^typeset -gA tool_secrets=($/&\n  newtool "CONTEXT7_API_KEY"/' "$T/secrets.zsh" >"$T/more.zsh"
sed 's/^{ echo "pi /{ echo "newtool /' "$T/bin/pi" >"$T/bin/newtool" && chmod +x "$T/bin/newtool"
run "source $T/more.zsh; newtool a"
check "a tool added to the table gets its secret" "newtool a CONTEXT7_API_KEY=c7" "$(out)"

run "GOPASS_AGE_PASSWORD=9999 pi; echo \$? > $T/rc"
check "wrong PIN: the tool does not start" "" "$(out)"
check "wrong PIN: fails" 1 "$(cat "$T/rc")"
run "GOPASS_AGE_PASSWORD=9999 mise ls"
check "wrong PIN: other mise commands still work" "mise ls" "$(out)"
# a new machine: mise installs gopass, so it must run before gopass is set up
mkdir -p "$T/empty/run"
run "HOME=$T/empty GOPASS_HOMEDIR=$T/empty XDG_RUNTIME_DIR=$T/empty/run mise install"
check "no store yet: mise install runs without a token" "mise install" "$(out)"
run "path=($T/bin /usr/bin /bin); mise install"
check "no gopass yet: mise install runs without a token" "mise install" "$(out)"
check "the entry is unchanged" 7 "$(gopass cat files/shell.sh </dev/null 2>/dev/null | grep -c '^export ')"

[ "$fails" -eq 0 ] && echo "secrets: all tests passed"
exit "$fails"
