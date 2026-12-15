#!/usr/bin/env bash
# Live headless test for extensions/skill-filter.ts (real pi pipeline).
#   (a) hidden skills leave the system prompt, the pointer section is added
#   (b) /skill:<hidden> commands still exist (RPC get_commands)
#   (d) measured size of the system prompt with and without the filter
#   (c) ROUTING=1: the model finds a hidden skill through the pointer
# Uses a temp project and a temp config; the real ~/.pi/agent/skill-filter.json
# is never read.
set -uo pipefail

EXT="${EXT:-$HOME/.pi/agent/extensions/skill-filter.ts}"
MODEL="${MODEL:-anthropic/claude-haiku-4-5}"
T=$(mktemp -d)
PROJ="$T/proj"; mkdir -p "$PROJ"
CFG="$T/cfg.json"
cat >"$CFG" <<EOF
{ "projects": { "$PROJ": { "hide": ["valen-swing", "earnings-crush", "omarchy-make-app"] } } }
EOF
PI=(pi --no-extensions -e "$EXT" --model "$MODEL")
fail=0
ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fail=1; }

cd "$PROJ" || exit 1

# Baseline: config file missing -> extension must filter nothing.
SKILL_FILTER_CONFIG="$T/missing.json" SKILL_FILTER_DEBUG="$T/base" \
  timeout 180 "${PI[@]}" --no-session --mode json -p "reply ok" >/dev/null 2>"$T/base.err"
SKILL_FILTER_CONFIG="$CFG" SKILL_FILTER_DEBUG="$T/filt" \
  timeout 180 "${PI[@]}" --no-session --mode json -p "reply ok" >/dev/null 2>"$T/filt.err"

python3 - "$T" <<'PY' || fail=1
import json, glob, sys
t = sys.argv[1]
def system(tag):
    files = sorted(glob.glob(f"{t}/{tag}/payload-*.json"))
    if not files:
        print(f"FAIL ({tag}) no payload dump; stderr:", open(f"{t}/{tag}.err").read()[-400:]); sys.exit(1)
    s = json.load(open(files[0]))["system"]
    return "".join(b.get("text", "") for b in s) if isinstance(s, list) else s
base, filt = system("base"), system("filt")
res = 0
def check(name, cond):
    global res
    print(("PASS " if cond else "FAIL ") + name); res |= (not cond)
check("(a0) baseline lists valen-swing", "<name>valen-swing</name>" in base)
check("(a0) baseline has no pointer", "<hidden_skills>" not in base)
check("(a1) filtered drops valen-swing", "<name>valen-swing</name>" not in filt)
check("(a1) filtered drops earnings-crush", "<name>earnings-crush</name>" not in filt)
check("(a1) filtered drops omarchy-make-app", "<name>omarchy-make-app</name>" not in filt)
check("(a2) filtered keeps dolly", "<name>dolly</name>" in filt)
check("(a3) pointer section present", "<hidden_skills>" in filt and "3 skills are hidden" in filt)
print(f"INFO (d) system chars: base={len(base)} filtered={len(filt)} saved={len(base)-len(filt)} (~{(len(base)-len(filt))//4} tokens)")
sys.exit(res)
PY

# (b) commands for hidden skills still exist.
printf '{"type":"get_commands","id":"1"}\n' | SKILL_FILTER_CONFIG="$CFG" \
  timeout 60 "${PI[@]}" --no-session --mode rpc >"$T/rpc.out" 2>"$T/rpc.err"
if python3 - "$T/rpc.out" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    try: m = json.loads(line)
    except Exception: continue
    if m.get("command") == "get_commands":
        names = {c["name"] for c in m["data"]["commands"]}
        sys.exit(0 if "skill:valen-swing" in names else 1)
sys.exit(1)
PY
then ok "(b) /skill:valen-swing still listed"; else bad "(b) /skill:valen-swing still listed"; fi

# (c) routing through the pointer (non-deterministic, opt-in).
if [ "${ROUTING:-0}" = 1 ]; then
  SKILL_FILTER_CONFIG="$CFG" timeout 300 "${PI[@]}" --no-session --mode json -p \
    "Scan for Valen Chua 1-hour swing breakout setups. First find the right skill and read its SKILL.md, then stop and name the file you read." \
    >"$T/route.out" 2>"$T/route.err"
  if grep -q 'valen-swing/SKILL.md' "$T/route.out"; then ok "(c) model found the hidden valen-swing skill"
  else bad "(c) model found the hidden valen-swing skill"; fi
fi

echo "artifacts: $T"
exit $fail
