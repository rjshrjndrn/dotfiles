#!/usr/bin/env bash
# Spec: git runs `git-ssh-gopass <gopass entry>` as core.sshCommand. ssh then sees only the key of that
# entry, in an ssh-agent that ends a few seconds after ssh. Without the key, ssh does not start.
# Uses real git, gopass and ssh-agent in a temp HOME, and a stub ssh; the real store is not touched.
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CMD="$ROOT/git/.local/bin/git-ssh-gopass"
GOPASS_BIN="$(mise which gopass 2>/dev/null || command -v gopass)"
T="$(mktemp -d /tmp/gsg-test.XXXXXX)"
unset GIT_SSH_COMMAND GIT_SSH SSH_AUTH_SOCK
export HOME="$T" GOPASS_HOMEDIR="$T" XDG_RUNTIME_DIR="$T/run" GOPASS_NO_NOTIFY=true GOPASS_AGE_PASSWORD=1234
# this test is a terminal, not pi: without the pinentry of pi, which opens a popup in the real tmux
unset TMUX TMUX_PANE
PATH="$(echo "$PATH" | tr ':' '\n' | grep -v '/\.pi/agent/bin$' | paste -sd: -)"
export PATH="$T/bin:$(dirname "$GOPASS_BIN"):$PATH"
trap 'rm -rf "$T"' EXIT
fails=0
check() { [ "$2" = "$3" ] || { echo "FAIL: $1: want [$2] got [$3]"; fails=$((fails + 1)); }; }

mkdir -p "$T/run" "$T/bin"
git config --global user.name t && git config --global user.email t@t
gopass config age.agent-enabled false >/dev/null
gopass age identities keygen </dev/null >/dev/null 2>&1
gopass --yes init --crypto age --path "$T/store" \
	"$(gopass age identities </dev/null 2>/dev/null | grep -o 'age1[a-z0-9]*' | head -1)" </dev/null >/dev/null 2>&1
ssh-keygen -q -t ed25519 -N '' -C orgkey -f "$T/key"
gopass cat ssh/org/key <"$T/key" >/dev/null 2>&1
stored() { gopass cat ssh/org/key </dev/null 2>/dev/null | shasum; }
before="$(stored)"

# stub ssh: log the loaded keys, the agent and the arguments
cat >"$T/bin/ssh" <<'S'
#!/bin/sh
echo "keys=$(ssh-add -l 2>/dev/null | awk '{print $3}' | xargs) args=$*" >>"$HOME/log"
echo "$SSH_AGENT_PID" >>"$HOME/pids"
case "$*" in -G* | *git-upload-pack*) ;; *) cat >"$HOME/stdin" ;; esac
exit "${STUB_RC:-0}"
S
chmod +x "$T/bin/ssh"

# real git: only the real connection gets the key, not the `ssh -G` probe of git
git -c core.sshCommand="$CMD ssh/org/key" ls-remote ssh://git@example.com:22/a/b </dev/null >/dev/null 2>&1
check "git probe does not open gopass" "keys= args=-G" "$(grep -e 'args=-G' "$T/log" | cut -c1-13)"
check "git connection has the key" "1" "$(grep -c '^keys=orgkey args=.*example.com git-upload-pack' "$T/log")"

rm -f "$T/log" "$T/pids"
echo gitdata | STUB_RC=7 "$CMD" ssh/org/key host "a b"
check "exit code of ssh is kept" "7" "$?"
check "arguments pass through" "keys=orgkey args=host a b" "$(cat "$T/log")"
check "stdin goes to ssh" "gitdata" "$(cat "$T/stdin")"
for _ in $(seq 15); do kill -0 "$(cat "$T/pids")" 2>/dev/null || break; sleep 1; done # ssh-agent looks for its parent every 10 s
check "agent ends soon after ssh" "gone" "$(kill -0 "$(cat "$T/pids")" 2>/dev/null && echo alive || echo gone)"

# a key that is already loaded in the shell is not offered
eval "$(ssh-agent)" >/dev/null
ssh-keygen -q -t ed25519 -N '' -C otherkey -f "$T/other" && ssh-add -q "$T/other" 2>/dev/null
rm -f "$T/log"
"$CMD" ssh/org/key host </dev/null
check "other loaded keys are hidden" "keys=orgkey args=host" "$(cat "$T/log")"
check "keys in the shell stay" "otherkey" "$(ssh-add -l | awk '{print $3}')"
ssh-agent -k >/dev/null

# no key: ssh must not start
notty() { perl -MPOSIX -e 'if (!fork) { POSIX::setsid(); exec @ARGV } wait; exit($? >> 8)' "$@"; }
for c in "wrong PIN:9999:ssh/org/key" "missing entry:1234:ssh/org/none"; do
	IFS=: read -r name pin entry <<<"$c"
	rm -f "$T/log"
	echo gitdata | GOPASS_AGE_PASSWORD="$pin" notty "$CMD" "$entry" host >/dev/null 2>"$T/err"
	check "$name fails" "1" "$?"
	check "$name does not start ssh" "no" "$([ -e "$T/log" ] && echo yes || echo no)"
	check "$name tells how to unlock" "1" "$(grep -c "gopass cat $entry" "$T/err")"
done

# new machine, gopass has no store yet: plain ssh, with the keys of the shell
rm -f "$T/log"
mkdir "$T/empty"
eval "$(ssh-agent)" >/dev/null
ssh-add -q "$T/other" 2>/dev/null
HOME="$T/empty" GOPASS_HOMEDIR="$T/empty" XDG_RUNTIME_DIR="$T/empty/run" "$CMD" ssh/org/key host "a b" </dev/null >/dev/null 2>&1
check "no store: plain ssh" "keys=otherkey args=host a b" "$(cat "$T/empty/log" 2>/dev/null)"
ssh-agent -k >/dev/null

# locked, in a terminal: asks for the PIN
rm -f "$T/log"
python3 - "$CMD" <<'P' >/dev/null
import os, pty, re, select, sys, time
os.environ.pop("GOPASS_AGE_PASSWORD")
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], [sys.argv[1], "ssh/org/key", "tty"])
buf, end = b"", time.time() + 20
while time.time() < end:
    if select.select([fd], [], [], 0.2)[0]:
        try: buf += os.read(fd, 4096)
        except OSError: break
        if re.search(rb"(?i)(pin|pass)[^\n]*: ?(\x1b\[[0-9;?]*[a-zA-Z])*$", buf):
            buf = b""; time.sleep(0.2); os.write(fd, b"1234\r")
    if os.path.exists(os.environ["HOME"] + "/log"): os.write(fd, b"\x04"); break
time.sleep(0.5)
P
check "locked, terminal: PIN prompt, then ssh" "keys=orgkey args=tty" "$(cat "$T/log" 2>/dev/null)"

check "stored key is unchanged" "$before" "$(stored)"

# install.sh on a new machine: ~/.local must not become a link into this repo
mkdir "$T/new"
eval "$(HOME="$T/new" bash -c "sed -n '/^mkdir -p .*local/p' '$ROOT/install.sh'" | sed "s|~|$T/new|g")"
stow -d "$ROOT" -t "$T/new" git
check "~/.local/bin is a real folder" "real" "$([ -L "$T/new/.local" ] || [ -L "$T/new/.local/bin" ] && echo link || echo real)"
check "commands are linked and run" "yes" "$([ -x "$T/new/.local/bin/git-ssh-gopass" ] && [ -x "$T/new/.local/bin/gopass-cat" ] && echo yes || echo no)"

[ "$fails" -eq 0 ] && echo "git-ssh-gopass: all tests passed"
exit "$fails"
