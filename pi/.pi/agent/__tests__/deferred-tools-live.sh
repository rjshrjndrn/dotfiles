#!/usr/bin/env bash
# Spec: rarely used own tools are deferred. They are not declared, and the
# model reaches them through tool_search when a task needs them:
#   1. the payload has tool_search and the kept tools, not the deferred ones
#   2. a pin request reaches acm_pin
#   3. a skill request reaches skill_search (the <hidden_skills> pointer names it)
#   4. web_search is gone (exa does the same job), and the prompt has no dolly section
# Costs about three cheap model runs. Run: bash __tests__/deferred-tools-live.sh
set -uo pipefail
MODEL=anthropic/claude-sonnet-5-5
DEFERRED="acm_status acm_graph_status acm_slide acm_map acm_pin acm_compact_messages
acm_save_memory acm_collect_garbage acm_forget subagent_ctl switch_session skill_search"
KEPT="tool_search acm_recall acm_clear name_session tlc_check subagent web_fetch"
GONE="web_search"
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
[ $fail = 0 ] && echo "PASS none of the 12 deferred tools declared"
for t in $GONE; do
  if grep -qx "$t" <<<"$TOOLS"; then echo "FAIL gone: $t"; fail=1; else echo "PASS gone: $t"; fi
done
if grep -q "^## dolly" "$WS/pin.tools.system"; then echo "FAIL no dolly section"; fail=1; else echo "PASS no dolly section"; fi

PIN=$(called pin)
if grep -qx acm_pin <<<"$PIN"; then echo "PASS pin request reaches acm_pin"; else echo "FAIL pin request reaches acm_pin (called: $(tr '\n' ' ' <<<"$PIN"))"; fail=1; fi

run skill "Is there a skill for getting YouTube video transcripts? Reply with its name only."
SK=$(called skill)
if grep -qx skill_search <<<"$SK"; then echo "PASS skill request reaches skill_search"; else echo "FAIL skill request reaches skill_search (called: $(tr '\n' ' ' <<<"$SK"))"; fail=1; fi
exit $fail
