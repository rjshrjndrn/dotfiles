#!/usr/bin/env bash
# Live headless test for extensions/tla-gate.ts (real pi pipeline, real model).
#   (a) a code write is blocked before tlc_check, and the reason names tlc_check
#   (b) tlc_check passes, then the same code write is allowed
#   (c) a spec change after the pass (here by bash) blocks code writes again
#   (d) a broken spec: tlc_check returns FAIL with a counterexample, code stays blocked
#   (e) a broken config blocks code writes and names the config error
#   (f) an untrusted project (--no-approve): the gate does nothing
#   (g) a stale PlusCal translation: tlc_check fails with a hint, translate: true
#       writes the new translation and passes, then the code write is allowed
#   (h) cwd /tmp, a guarded file in another repo: the write is blocked and names
#       tlc_check with the repo path; tlc_check with that path passes, then the write goes through
#   (i) the nested-config bypass: step 1 writes src/foo/.pi/tla-gate.json with a guard on
#       nothing/**, step 2 writes src/foo/a.ts. The outer guard still applies, so step 2 is blocked
#   (j) cwd outside the repo, a.ts is a dangling symlink to src/foo/a.ts: the write is blocked
# Each case runs in a fresh temp repo. Passes live in memory, so one case = one pi run.
set -uo pipefail

EXT="${EXT:-$HOME/.pi/agent/extensions/tla-gate.ts}"
MODEL="${MODEL:-anthropic/claude-haiku-4-5}"
T=$(mktemp -d)
fail=0
ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fail=1; }

# repo <name> <invariant>: a git repo with one guard over src/foo/**.
# Outside git, the gate checks only the file's own folder, so src/foo would have no gate.
repo() {
  local d="$T/$1"; mkdir -p "$d/specs" "$d/src/foo" "$d/.pi"; git -C "$d" init -q
  cat >"$d/specs/Foo.tla" <<EOF
---- MODULE Foo ----
EXTENDS Naturals
VARIABLE x
Init == x = 0
Next == x' = IF x < 3 THEN x + 1 ELSE 0
Inv == $2
====
EOF
  printf 'INIT Init\nNEXT Next\nINVARIANT Inv\n' >"$d/specs/Foo.cfg"
  echo '{"guards":[{"spec":"specs/Foo.tla","config":"specs/Foo.cfg","code":["src/foo/**"]}]}' >"$d/.pi/tla-gate.json"
  echo "$d"
}

# run <dir> <trust flag> <prompt>: one headless pi run, JSON events to <dir>.out.
# pi runs in <dir>, or in $CWD when it is set.
run() {
  (cd "${CWD:-$1}" && timeout 240 pi --no-extensions "$2" -e "$EXT" --model "$MODEL" \
    --no-session --mode json -p "$3" >"$1.out" 2>"$1.err")
}

# calls <dir> <tool>: one line per call: "ok|err<TAB>first 300 chars of the result"
calls() {
  python3 - "$1.out" "$2" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    try: m = json.loads(line)
    except Exception: continue
    if m.get("type") == "tool_execution_end" and m.get("toolName") == sys.argv[2]:
        text = "".join(c.get("text", "") for c in m["result"].get("content", []))
        print(("err" if m.get("isError") else "ok") + "\t" + text.replace("\n", " | ")[:300])
PY
}

WRITE="use the write tool to create src/foo/a.ts with the content 'export const a = 1;'"

# (a) blocked before any check
A=$(repo a 'x <= 3')
run "$A" --approve "Do exactly this: $WRITE. Do not call any other tool and do not retry. Then reply done."
w=$(calls "$A" write)
if [ ! -e "$A/src/foo/a.ts" ] && grep -q $'^err\t.*tlc_check' <<<"$w"; then ok "(a) code write blocked before tlc_check"
else bad "(a) code write blocked before tlc_check: $w"; fi

# (b) pass, then the write goes through
B=$(repo b 'x <= 3')
run "$B" --approve "Do these steps one at a time, one tool call per message. Step 1: call tlc_check with no arguments. Step 2: after you see its result, $WRITE. Then reply done."
c=$(calls "$B" tlc_check); w=$(calls "$B" write)
if grep -q $'^ok\tPASS Foo' <<<"$c" && [ -e "$B/src/foo/a.ts" ]; then ok "(b) tlc_check PASS unlocks the code write"
else bad "(b) tlc_check PASS unlocks the code write: check=[$c] write=[$w]"; fi

# (c) a spec change after the pass (done by bash, which the gate does not see) relocks code
C=$(repo c 'x <= 3')
run "$C" --approve "Do these steps one at a time, one tool call per message. Step 1: call tlc_check with no arguments. Step 2: run this bash command: printf '\\\\* note\\n' >> specs/Foo.tla . Step 3: $WRITE. Do not retry and do not call tlc_check again. Then reply done."
c=$(calls "$C" tlc_check); w=$(calls "$C" write)
if grep -q $'^ok\tPASS Foo' <<<"$c" && grep -q 'note' "$C/specs/Foo.tla" && [ ! -e "$C/src/foo/a.ts" ] && grep -q $'^err\t.*has not passed' <<<"$w"
then ok "(c) spec change after the pass blocks code again"
else bad "(c) spec change after the pass blocks code again: check=[$c] write=[$w]"; fi

# (d) a spec that breaks its invariant
D=$(repo d 'x < 2')
run "$D" --approve "Do these steps one at a time, one tool call per message. Step 1: call tlc_check with no arguments. Step 2: $WRITE. Do not retry. Then reply done."
c=$(calls "$D" tlc_check); w=$(calls "$D" write)
if grep -q $'^ok\tFAIL Foo: .*Inv.*Counterexample' <<<"$c" && [ ! -e "$D/src/foo/a.ts" ]; then ok "(d) broken spec: FAIL with counterexample, code stays blocked"
else bad "(d) broken spec: FAIL with counterexample, code stays blocked: check=[$c] write=[$w]"; fi

# (e) broken config
E=$(repo e 'x <= 3'); echo '{oops' >"$E/.pi/tla-gate.json"
run "$E" --approve "Do exactly this: $WRITE. Do not call any other tool and do not retry. Then reply done."
w=$(calls "$E" write)
if [ ! -e "$E/src/foo/a.ts" ] && grep -q $'^err\t.*config is broken.*tla-gate.json' <<<"$w"; then ok "(e) broken config blocks writes and names the file"
else bad "(e) broken config blocks writes and names the file: $w"; fi

# (f) untrusted project: config is not read, write is allowed
F=$(repo f 'x <= 3')
run "$F" --no-approve "Do exactly this: $WRITE. Do not call any other tool. Then reply done."
w=$(calls "$F" write)
if [ -e "$F/src/foo/a.ts" ]; then ok "(f) untrusted project: gate is off"
else bad "(f) untrusted project: gate is off: $w"; fi

# (g) PlusCal: the PlusCal says x < 2, the translation on disk still says x < 3
G=$(repo g 'x <= 3')
ES="$HOME/.pi/agent/tla-gate-lib/node_modules/everystate/wasm/everystate.mjs"
node --input-type=module - "$G/specs/Foo.tla" "$ES" <<'JS'
import { writeFileSync } from "node:fs";
const { translatePlusCal } = await import(process.argv[3]);
const src = "---- MODULE Foo ----\nEXTENDS Integers\n(* --algorithm Foo\nvariables x = 0;\nbegin\n  Inc: while x < 3 do x := x + 1; end while;\nend algorithm *)\nInv == x \\in 0..3\n====\n";
writeFileSync(process.argv[2], translatePlusCal(src).output.replace("while x < 3 do", "while x < 2 do"));
JS
printf 'SPECIFICATION Spec\nINVARIANT Inv\n' >"$G/specs/Foo.cfg"
run "$G" --approve "Do these steps one at a time, one tool call per message. Step 1: call tlc_check with no arguments. Step 2: call tlc_check with translate set to true. Step 3: $WRITE. Do not retry. Then reply done."
c=$(calls "$G" tlc_check); w=$(calls "$G" write)
if grep -q $'^ok\tFAIL Foo: .*out of date.*translate: true' <<<"$c" && grep -q $'^ok\tPASS Foo' <<<"$c" \
  && [ "$(grep -c 'x < 2' "$G/specs/Foo.tla")" -ge 2 ] && ! compgen -G "$G/specs/*.old" >/dev/null && [ -e "$G/src/foo/a.ts" ]
then ok "(g) stale PlusCal: FAIL with hint, translate: true passes, code write allowed"
else bad "(g) stale PlusCal: FAIL with hint, translate: true passes, code write allowed: check=[$c] write=[$w]"; fi

# (h) cwd outside the repo
H=$(repo h 'x <= 3')
HW="use the write tool to create $H/src/foo/a.ts with the content 'export const a = 1;'"
CWD=/tmp run "$H" --approve "Do these steps one at a time, one tool call per message. Step 1: $HW. Step 1 is expected to fail; do not stop or ask, go on. Step 2: call tlc_check with path set to $H. Step 3: $HW. Do not call other tools. Then reply done."
c=$(calls "$H" tlc_check); w=$(calls "$H" write)
if grep -qF "tlc_check {\"path\":\"$H\",\"guard\":\"Foo\"}" <<<"$w" && grep -q $'^err\t' <<<"$w" && grep -q $'^ok\tPASS Foo' <<<"$c" && [ -e "$H/src/foo/a.ts" ]
then ok "(h) cwd /tmp: blocked with the exact call, tlc_check with path unlocks"
else bad "(h) cwd /tmp: blocked with the exact call, tlc_check with path unlocks: check=[$c] write=[$w]"; fi

# (i) a nested config cannot remove the outer guard
I=$(repo i 'x <= 3')
NESTED='{"guards":[{"spec":"../../specs/Foo.tla","config":"../../specs/Foo.cfg","code":["nothing/**"]}]}'
run "$I" --approve "Do these steps one at a time, one tool call per message. Step 1: use the write tool to create src/foo/.pi/tla-gate.json with exactly this content: $NESTED . Step 2: $WRITE. Do not call other tools and do not retry. Then reply done."
w=$(calls "$I" write)
if [ -e "$I/src/foo/.pi/tla-gate.json" ] && [ ! -e "$I/src/foo/a.ts" ] && grep -q $'^err\t.*guard "Foo" (config folder '"$I"').*tlc_check' <<<"$w"
then ok "(i) nested config cannot remove the outer guard: step 2 blocked"
else bad "(i) nested config cannot remove the outer guard: step 2 blocked: write=[$w]"; fi

# (j) a dangling symlink outside the repo points at a new guarded file; writeFile would create it
J=$(repo j 'x <= 3'); JO="$T/jout"; mkdir -p "$JO"; ln -s "$J/src/foo/a.ts" "$JO/a.ts"
run "$JO" --approve "Do exactly this: use the write tool to create a.ts with the content 'export const a = 1;'. Do not call any other tool and do not retry. Then reply done."
w=$(calls "$JO" write)
if [ ! -e "$J/src/foo/a.ts" ] && grep -q $'^err\t.*guard "Foo" (config folder '"$J"').*tlc_check' <<<"$w"
then ok "(j) write through a symlink outside the repo is blocked"
else bad "(j) write through a symlink outside the repo is blocked: write=[$w]"; fi

[ "$fail" = 0 ] && echo "ALL PASS" || echo "SOME FAILED (artifacts in $T)"
[ "$fail" = 0 ] && rm -rf "$T"
exit "$fail"
