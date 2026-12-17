#!/usr/bin/env bash
# Spec: pi declares the lsp_* tools only when the project root has a code
# marker. A git repo with no marker gets none; one with go.mod gets all 10.
# Post-edit diagnostics stay on in the repo with no marker.
# Costs three cheap model calls. Run: bash __tests__/omp-lsp-gate-live.sh
set -uo pipefail
WS=$(mktemp -d /tmp/lsp-gate.XXXX)
trap 'rm -rf "$WS"' EXIT

cat >"$WS/dump.ts" <<'EOF'
import { writeFileSync } from "node:fs";
export default function (pi: any) {
	pi.on("before_provider_request", (event: any) => {
		writeFileSync(process.env.DUMP!, JSON.stringify(event.payload.tools.map((t: any) => t.name)));
	});
}
EOF

# Print how many lsp_* tools pi declares in dir $1.
count_lsp() {
  (cd "$1" && DUMP="$WS/$2.json" pi --no-session --print --model anthropic/claude-sonnet-5-5 \
    -e "$WS/dump.ts" "Reply with: ok" >/dev/null 2>&1)
  jq '[.[] | select(startswith("lsp_"))] | length' "$WS/$2.json" 2>/dev/null || echo "no-dump"
}

mkdir -p "$WS/plain" "$WS/code"
git -C "$WS/plain" init -q; echo hi >"$WS/plain/README.md"
git -C "$WS/code" init -q; printf 'module probe\n\ngo 1.22\n' >"$WS/code/go.mod"

fail=0
n=$(count_lsp "$WS/plain" plain)
if [ "$n" = 0 ]; then echo "PASS no marker: 0 lsp tools"; else echo "FAIL no marker: $n lsp tools"; fail=1; fi
n=$(count_lsp "$WS/code" code)
if [ "$n" = 10 ]; then echo "PASS go.mod: 10 lsp tools"; else echo "FAIL go.mod: $n lsp tools"; fail=1; fi

printf '#!/usr/bin/env bash\n# PLACEHOLDER\n' >"$WS/plain/p.sh"
(cd "$WS/plain" && pi --no-session --mode json --model anthropic/claude-sonnet-5-5 -t read,edit -p \
  "Use the edit tool one time. In p.sh replace the placeholder line with: rm \$1" \
  >"$WS/edit.jsonl" 2>/dev/null)
EDIT=$(jq -r 'select(.type=="tool_execution_end" and .toolName=="edit") | .result.content[]?.text' "$WS/edit.jsonl")
if grep -qE 'p\.sh.*SC2086' <<<"$EDIT"; then echo "PASS no marker: post-edit diagnostics"; else echo "FAIL no marker: post-edit diagnostics"; fail=1; fi
exit $fail
