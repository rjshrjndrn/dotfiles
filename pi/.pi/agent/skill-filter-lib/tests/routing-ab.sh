#!/usr/bin/env bash
# Routing A/B: does the model still find a hidden skill?
#   A = old extension (rg pointer, hide list) from git ref $OLD_REF
#   B = current extension (cwd rule, skill_search)
# Both arms hide all skills. Prompts carry no hint to look for a skill.
# Pass = the model reads the expected SKILL.md (read or bash) within the timeout.
# Each run gets its own temp cwd with a copy of $CONTEXT (project rules).
# Usage: RUNS=3 bash routing-ab.sh
set -uo pipefail

DOT="${DOT:-$HOME/dotfiles}"
OLD_REF="${OLD_REF:-e36b42d}"
MODEL="${MODEL:-anthropic/claude-haiku-4-5}"
RUNS="${RUNS:-3}"
CONTEXT="${CONTEXT:-$HOME/llm-wiki/CLAUDE.md}"
NEW_EXT="$DOT/pi/.pi/agent/extensions/skill-filter.ts"

T=$(mktemp -d)
OLD="$T/old"
git -C "$DOT" worktree add -q --detach "$OLD" "$OLD_REF" || exit 1
trap 'git -C "$DOT" worktree remove --force "$OLD"' EXIT
OLD_EXT="$OLD/pi/.pi/agent/extensions/skill-filter.ts"

# Arm A hides every installed skill, the same set the cwd rule hides in B.
ALL=$(cd "$T" && printf '{"type":"get_commands","id":"1"}\n' | timeout 60 pi --no-extensions --no-session --mode rpc 2>/dev/null |
  python3 -c 'import json,sys
for l in sys.stdin:
  try: m=json.loads(l)
  except Exception: continue
  if m.get("command")=="get_commands": print(json.dumps([c["name"][6:] for c in m["data"]["commands"] if c["name"].startswith("skill:")]))')
mkdir -p "$T/runs"
echo "{\"projects\":{\"$T/runs\":{\"hide\":$ALL}}}" >"$T/cfg-a.json"

declare -A PROMPT=(
  [clear]="Scan for Valen Chua 1-hour swing breakout setups."
  [vague]="ingest this video: https://www.youtube.com/watch?v=jNQXAC9IVRw"
)
declare -A TARGET=([clear]="valen-swing/SKILL.md" [vague]="baoyu-youtube-transcript/SKILL.md")

run() { # arm kind i
  local arm=$1 kind=$2 i=$3 dir="$T/runs/$1-$2-$3" ext cfg
  mkdir -p "$dir" && cp "$CONTEXT" "$dir/"
  if [ "$arm" = A ]; then ext=$OLD_EXT; cfg="$T/cfg-a.json"; else ext=$NEW_EXT; cfg="$T/missing.json"; fi
  (cd "$dir" && SKILL_FILTER_CONFIG="$cfg" timeout 180 pi --no-extensions -e "$ext" --model "$MODEL" \
    -t read,bash,skill_search --no-session --mode json -p "${PROMPT[$kind]}" >"$dir.out" 2>"$dir.err")
}

for arm in A B; do for kind in clear vague; do for i in $(seq "$RUNS"); do run $arm $kind "$i" & done; done; done
wait

python3 - "$T/runs" "${TARGET[clear]}" "${TARGET[vague]}" <<'PY'
import json, glob, os, sys
root, targets = sys.argv[1], {"clear": sys.argv[2], "vague": sys.argv[3]}
rows = {}
for f in sorted(glob.glob(f"{root}/*.out")):
    arm, kind, i = os.path.basename(f)[:-4].split("-")
    found = searched = False; calls = 0
    for line in open(f):
        try: m = json.loads(line)
        except Exception: continue
        if m.get("type") != "tool_execution_start": continue
        calls += 1
        args = json.dumps(m.get("args", {}))
        if m.get("toolName") == "skill_search" or "SKILL.md" in args and "rg" in args: searched = True
        if targets[kind] in args and not found: found = calls
    rows.setdefault((arm, kind), []).append((found, searched))
    print(f"{arm} {kind} run{i}: {'FOUND at call ' + str(found) if found else 'missed'}; searched={searched}; tool calls={calls}")
print()
for (arm, kind), r in sorted(rows.items()):
    print(f"SUMMARY arm {arm} {kind}: {sum(1 for f, _ in r if f)}/{len(r)} found, {sum(1 for _, s in r if s)}/{len(r)} searched")
PY
echo "artifacts: $T"
