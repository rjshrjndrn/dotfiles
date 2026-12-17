#!/usr/bin/env bash
# Gate for gateway-hide: MCP calls must work as well without the mcp gateway.
#   gateway-hide-gate.sh run <arm>   3 prompts (exa, cc, Linear) x 3 runs, results to $OUT/<arm>.tsv
#   gateway-hide-gate.sh compare     PASS when "after" has 9/9 correct MCP calls, mcp not
#                                    declared, and a mean call count not above "before"
# Costs 9 cheap model runs per arm.
set -uo pipefail
MODEL=anthropic/claude-sonnet-5-5
OUT=${GATE_OUT:-/tmp/gateway-hide-gate}
mkdir -p "$OUT"

PROMPTS=(
  "exa|Search the web with exa for 'pi coding agent tool_search'. Reply with the first result title only."
  "cc|Use Context7 to find the library id for vitest. Reply with the id only."
  "linear|List my 3 most recent Linear issues. Read only. Reply with their ids only."
)

run_arm() {
  local arm=$1 ws; ws=$(mktemp -d /tmp/gate.XXXX); git -C "$ws" init -q
  cat >"$ws/dump.ts" <<'EOF'
import { existsSync, writeFileSync } from "node:fs";
export default function (pi: any) {
	pi.on("before_provider_request", (e: any) => {
		const f = process.env.DUMP!;
		if (!existsSync(f)) writeFileSync(f, e.payload.tools.map((t: any) => t.name).join("\n"));
	});
}
EOF
  : >"$OUT/$arm.tsv"
  for k in 1 2 3; do
    for p in "${PROMPTS[@]}"; do
      local srv=${p%%|*} q=${p#*|}
      local j="$ws/$srv$k.jsonl"
      (cd "$ws" && DUMP="$ws/$srv$k.tools" pi --approve --no-session --mode json --model $MODEL \
        -e "$ws/dump.ts" -p "$q" >"$j" 2>/dev/null)
      local calls ok declared
      calls=$(jq -s '[.[] | select(.type=="tool_execution_start")] | length' "$j")
      # correct: a tool of that server ran, directly, in codemode, or through the gateway
      ok=$(jq -s --arg s "$srv" '[.[] | select(.type=="tool_execution_end" and (.isError|not))
        | select((.toolName|startswith("mcp__"+$s+"__")) or (.toolName=="mcp" and ((.args.tool // "")|tostring|startswith($s))))] | length > 0' "$j")
      declared=$(grep -cx mcp "$ws/$srv$k.tools")
      printf "%s\t%s\t%s\t%s\t%s\n" "$srv" "$k" "$calls" "$ok" "$declared" | tee -a "$OUT/$arm.tsv"
    done
  done
  rm -rf "$ws"
}

compare() {
  local b=$OUT/before.tsv a=$OUT/after.tsv fail=0
  local mb ma okn dec
  mb=$(awk '{s+=$3} END{printf "%.2f", s/NR}' "$b"); ma=$(awk '{s+=$3} END{printf "%.2f", s/NR}' "$a")
  okn=$(awk '$4=="true"' "$a" | wc -l); dec=$(awk '$5!=0' "$a" | wc -l)
  for s in exa cc linear; do
    printf "  %-7s calls before %s  after %s\n" $s \
      "$(awk -v s=$s '$1==s{printf "%s ", $3}' "$b")" "$(awk -v s=$s '$1==s{printf "%s ", $3}' "$a")"
  done
  if [ "$okn" = 9 ]; then echo "PASS correct MCP call 9/9"; else echo "FAIL correct MCP call $okn/9"; fail=1; fi
  if [ "$dec" = 0 ]; then echo "PASS mcp not declared 9/9"; else echo "FAIL mcp declared in $dec/9"; fail=1; fi
  if awk -v a="$ma" -v b="$mb" 'BEGIN{exit !(a<=b)}'; then echo "PASS mean calls $ma <= $mb"; else echo "FAIL mean calls $ma > $mb"; fail=1; fi
  return $fail
}

case ${1:-} in
  run) run_arm "$2" ;;
  compare) compare ;;
  *) echo "usage: $0 run <arm> | compare" >&2; exit 2 ;;
esac
