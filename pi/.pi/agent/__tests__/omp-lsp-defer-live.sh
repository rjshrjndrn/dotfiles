#!/usr/bin/env bash
# Spec: pi declares no lsp_* tool at the start, also in a code project.
# tool_search loads an lsp_* tool when a task needs it. Post-edit
# diagnostics stay on. Costs three cheap model calls.
# Run: bash __tests__/omp-lsp-defer-live.sh
set -uo pipefail
WS=$(mktemp -d /tmp/lsp-gate.XXXX)
trap 'rm -rf "$WS"' EXIT
MODEL=anthropic/claude-sonnet-5-5

cat >"$WS/dump.ts" <<'EOF'
import { writeFileSync, existsSync } from "node:fs";
export default function (pi: any) {
	pi.on("before_provider_request", (event: any) => {
		if (!existsSync(process.env.DUMP!)) writeFileSync(process.env.DUMP!, JSON.stringify(event.payload.tools.map((t: any) => t.name)));
	});
}
EOF

mkdir -p "$WS/code"
git -C "$WS/code" init -q; printf 'module probe\n\ngo 1.22\n' >"$WS/code/go.mod"
printf '#!/usr/bin/env bash\n# PLACEHOLDER\n' >"$WS/code/p.sh"
fail=0

(cd "$WS/code" && DUMP="$WS/code.json" pi --no-session --mode json --model $MODEL -e "$WS/dump.ts" -p \
  "Use the lsp_status tool to report the language servers. Reply with one line." >"$WS/status.jsonl" 2>/dev/null)
n=$(jq '[.[] | select(startswith("lsp_"))] | length' "$WS/code.json" 2>/dev/null || echo no-dump)
if [ "$n" = 0 ]; then echo "PASS go.mod: 0 lsp tools at start"; else echo "FAIL go.mod: $n lsp tools at start"; fail=1; fi
CALLS=$(jq -r 'select(.type=="tool_execution_start") | .toolName' "$WS/status.jsonl")
if grep -qx tool_search <<<"$CALLS" && grep -qx lsp_status <<<"$CALLS"; then echo "PASS tool_search loads lsp_status"
else echo "FAIL tool_search loads lsp_status (called: $(tr '\n' ' ' <<<"$CALLS"))"; fail=1; fi

(cd "$WS/code" && pi --no-session --mode json --model $MODEL -t read,edit -p \
  "I approve this change, do it now with no questions. Use the edit tool one time. In p.sh replace the placeholder line with: rm \$1" \
  >"$WS/edit.jsonl" 2>/dev/null)
EDIT=$(jq -r 'select(.type=="tool_execution_end" and .toolName=="edit") | .result.content[]?.text' "$WS/edit.jsonl")
if grep -qE 'p\.sh.*SC2086' <<<"$EDIT"; then echo "PASS post-edit diagnostics"; else echo "FAIL post-edit diagnostics"; fail=1; fi
exit $fail
