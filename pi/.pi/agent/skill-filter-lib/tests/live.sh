#!/usr/bin/env bash
# Live headless test for extensions/skill-filter.ts (real pi pipeline).
#   (a) cwd rule: only the project skill and alwaysLoad names are listed;
#       the pointer names skill_search; the tool is registered
#   (b) /skill:<hidden> commands still exist (RPC get_commands)
#   (c) skill_search returns valen-swing for "swing breakout" (one model call)
#   (d) measured system prompt size with and without the extension
#   (e) a broken config makes pi exit 1 and names the file and the key
# Uses a temp project and temp configs; the real ~/.pi/agent/skill-filter.json
# is never read.
set -uo pipefail

EXT="${EXT:-$HOME/.pi/agent/extensions/skill-filter.ts}"
MODEL="${MODEL:-anthropic/claude-haiku-4-5}"
T=$(mktemp -d)
PROJ="$T/proj"; mkdir -p "$PROJ/.agents/skills/local-skill"  # project skills load only with --approve (trust)
printf -- '---\nname: local-skill\ndescription: A skill that lives in the test project.\n---\nBody.\n' \
  >"$PROJ/.agents/skills/local-skill/SKILL.md"
CFG="$T/cfg.json"
echo '{ "alwaysLoad": ["dolly"] }' >"$CFG"
BASE=(pi --no-extensions --approve --model "$MODEL")
PI=(pi --no-extensions --approve -e "$EXT" --model "$MODEL")
fail=0
ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fail=1; }

cd "$PROJ" || exit 1

# Baseline: no skill filter. The payload dump lives in the extension,
# so the baseline loads a tiny dump-only extension instead.
cat >"$T/none.ts" <<'EOF'
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export default function (pi: any) {
  const d = process.env.SKILL_FILTER_DEBUG!; let n = 0;
  pi.on("before_provider_request", (e: any) => { mkdirSync(d, { recursive: true }); writeFileSync(join(d, `payload-${++n}.json`), JSON.stringify(e.payload)); });
}
EOF
SKILL_FILTER_DEBUG="$T/base" timeout 180 "${BASE[@]}" -e "$T/none.ts" --no-session --mode json -p "reply ok" \
  >/dev/null 2>"$T/base.err"
SKILL_FILTER_CONFIG="$CFG" SKILL_FILTER_DEBUG="$T/filt" \
  timeout 180 "${PI[@]}" --no-session --mode json -p "reply ok" >/dev/null 2>"$T/filt.err"

python3 - "$T" <<'PY' || fail=1
import json, glob, re, sys
t = sys.argv[1]
def payload(tag):
    files = sorted(glob.glob(f"{t}/{tag}/payload-*.json"))
    if not files:
        print(f"FAIL ({tag}) no payload dump; stderr:", open(f"{t}/{tag}.err").read()[-400:]); sys.exit(1)
    p = json.load(open(files[0])); s = p["system"]
    return ("".join(b.get("text", "") for b in s) if isinstance(s, list) else s), p.get("tools", [])
(base, _), (filt, tools) = payload("base"), payload("filt")
listed = re.findall(r"<name>(.*?)</name>", filt)
res = 0
def check(name, cond):
    global res
    print(("PASS " if cond else "FAIL ") + name); res |= (not cond)
check("(a0) baseline lists valen-swing and local-skill", "<name>valen-swing</name>" in base and "<name>local-skill</name>" in base)
check(f"(a1) filtered lists only local-skill + dolly, got {listed}", sorted(listed) == ["dolly", "local-skill"])
check("(a2) pointer names skill_search", re.search(r"<hidden_skills>[^<]*skill_search", filt) is not None)
check("(a3) skill_search tool registered", any(x.get("name") == "skill_search" for x in tools))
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

# (c) skill_search returns valen-swing (the model is told the exact call).
SKILL_FILTER_CONFIG="$CFG" timeout 180 "${PI[@]}" --no-session --mode json -p \
  "Call the skill_search tool one time with query 'swing breakout'. Then reply done." >"$T/search.out" 2>"$T/search.err"
if python3 - "$T/search.out" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    try: m = json.loads(line)
    except Exception: continue
    if m.get("type") == "tool_execution_end" and m.get("toolName") == "skill_search":
        text = "".join(c.get("text", "") for c in m["result"]["content"])
        print("INFO (c) top hit:", text.splitlines()[0] if text else "(empty)")
        sys.exit(0 if text.startswith("valen-swing ") else 1)
sys.exit(1)
PY
then ok "(c) skill_search ranks valen-swing first"; else bad "(c) skill_search ranks valen-swing first"; fi

# (e) a broken config stops pi and names the file and the key.
BAD="$T/bad.json"
echo '{ "projects": { "~/x": { "hide": ["a"] } } }' >"$BAD"
SKILL_FILTER_CONFIG="$BAD" timeout 60 "${PI[@]}" --no-session -p "reply ok" >"$T/bad.out" 2>&1
code=$?
if [ "$code" = 1 ] && grep -q "$BAD" "$T/bad.out" && grep -q '"hide"' "$T/bad.out"; then
  ok "(e) broken config exits 1 and names file + key"
else
  bad "(e) broken config exits 1 and names file + key (code=$code)"; tail -5 "$T/bad.out"
fi

[ "$fail" = 0 ] && echo "ALL PASS" || echo "SOME FAILED (artifacts in $T)"
[ "$fail" = 0 ] && rm -rf "$T"
exit "$fail"
