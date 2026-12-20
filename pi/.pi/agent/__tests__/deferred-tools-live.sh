#!/usr/bin/env bash
# Spec: lean start. The first request declares only the core tools,
# acm_recall, tool_search, web_fetch, tlc_check and todo. The model reaches all other tools
# through tool_search when a task needs them:
#   1. the payload has the kept tools, not the deferred or gone ones
#   2. the prompt lists no skills, no hot files, and no dolly section
#   3. a pin request reaches acm_pin
#   4. a skill request reaches skill_search (the <hidden_skills> pointer names it)
#   5. /acm-prune reaches acm_map with no tool_search (startPrune declares it)
#   6. a web search request reaches an exa MCP tool
# Costs about five cheap model runs. Run: bash __tests__/deferred-tools-live.sh
set -uo pipefail
MODEL=anthropic/claude-sonnet-5-5
DEFERRED="acm_status acm_graph_status acm_slide acm_map acm_pin acm_compact_messages
acm_save_memory acm_collect_garbage acm_forget subagent_ctl switch_session skill_search
subagent name_session acm_clear"
KEPT="Read Bash Edit Write tool_search acm_recall web_fetch tlc_check todo"
GONE="web_search codemode mcp"
WS=$(mktemp -d /tmp/deferred.XXXX)
trap 'rm -rf "$WS"' EXIT
git -C "$WS" init -q

cat >"$WS/dump.ts" <<'EOF'
import { existsSync, writeFileSync } from "node:fs";
export default function (pi: any) {
	pi.on("before_provider_request", (event: any) => {
		const f = process.env.DUMP!;
		if (existsSync(f)) return;
		writeFileSync(f, event.payload.tools.map((t: any) => t.name).join("\n"));
		writeFileSync(f + ".system", event.payload.system.map((b: any) => b.text).join("\n"));
	});
}
EOF

# run <name> <prompt>: one print-mode run in $WS; events go to $WS/<name>.jsonl
run() {
  (cd "$WS" && DUMP="$WS/$1.tools" pi --approve --no-session --mode json --model $MODEL \
    -e "$WS/dump.ts" -p "$2" >"$WS/$1.jsonl" 2>/dev/null)
}
called() { jq -r 'select(.type=="tool_execution_start") | .toolName' "$WS/$1.jsonl" | sort -u; }

fail=0
run pin "Use the ACM pin tool to pin the entry with id abcd1234. Do nothing else."
TOOLS=$(cat "$WS/pin.tools")
for t in $KEPT; do
  if grep -qx "$t" <<<"$TOOLS"; then echo "PASS declared: $t"; else echo "FAIL declared: $t"; fail=1; fi
done
for t in $DEFERRED; do
  if grep -qx "$t" <<<"$TOOLS"; then echo "FAIL not declared: $t"; fail=1; fi
done
[ $fail = 0 ] && echo "PASS none of the 15 deferred tools declared"
for t in $GONE; do
  if grep -qx "$t" <<<"$TOOLS"; then echo "FAIL gone: $t"; fail=1; else echo "PASS gone: $t"; fi
done
if grep -q "^## dolly" "$WS/pin.tools.system"; then echo "FAIL no dolly section"; fail=1; else echo "PASS no dolly section"; fi
if grep -q "<available_skills>" "$WS/pin.tools.system"; then echo "FAIL no skills listed"; fail=1; else echo "PASS no skills listed"; fi
if grep -q "<mcp_servers>\|<codemode>" "$WS/pin.tools.system"; then echo "FAIL no codemode sections"; fail=1; else echo "PASS no codemode sections"; fi

PIN=$(called pin)
if grep -qx acm_pin <<<"$PIN"; then echo "PASS pin request reaches acm_pin"; else echo "FAIL pin request reaches acm_pin (called: $(tr '\n' ' ' <<<"$PIN"))"; fail=1; fi

run skill "Is there a skill for getting YouTube video transcripts? Reply with its name only."
SK=$(called skill)
if grep -qx skill_search <<<"$SK"; then echo "PASS skill request reaches skill_search"; else echo "FAIL skill request reaches skill_search (called: $(tr '\n' ' ' <<<"$SK"))"; fail=1; fi
# The prune prompt asks for acm_map; it must be declared, so no search first.
# Print mode ends before the steered prompt runs, so use RPC mode.
(cd "$WS" && { echo '{"id":"p1","type":"prompt","message":"/acm-prune"}'
  for _ in $(seq 60); do grep -q '"agent_settled"' "$WS/prune.jsonl" 2>/dev/null && break; sleep 2; done; } |
  pi --mode rpc --no-session --model $MODEL >"$WS/prune.jsonl" 2>/dev/null)
PR=$(called prune)
if grep -qx acm_map <<<"$PR" && ! grep -qx tool_search <<<"$PR"; then echo "PASS /acm-prune reaches acm_map"; else echo "FAIL /acm-prune reaches acm_map (called: $(tr '\n' ' ' <<<"$PR"))"; fail=1; fi

run exa "Search the web with exa for 'pi coding agent'. Reply with the first result title only."
EX=$(called exa)
if grep -q "^mcp__exa__" <<<"$EX"; then echo "PASS web search reaches exa"; else echo "FAIL web search reaches exa (called: $(tr '\n' ' ' <<<"$EX"))"; fail=1; fi
exit $fail
