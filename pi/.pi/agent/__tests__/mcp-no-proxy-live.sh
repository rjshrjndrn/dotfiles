#!/usr/bin/env bash
# Spec: pi declares the "mcp" gateway tool, but no per-server
# mcp__<server> proxy tools (namespaceProxyTools: false). MCP stays
# reachable: a real mcp call to exa returns a result, not an error.
# Costs a few model calls. Run: bash __tests__/mcp-no-proxy-live.sh
set -uo pipefail
WS=$(mktemp -d /tmp/mcp-proxy.XXXX)
trap 'rm -rf "$WS"' EXIT

# Extension that writes the first provider payload to $WS/payload.json.
cat >"$WS/dump.ts" <<EOF
import { existsSync, writeFileSync } from "node:fs";
export default function (pi: any) {
	pi.on("before_provider_request", (event: any) => {
		const f = "$WS/payload.json";
		if (!existsSync(f)) writeFileSync(f, JSON.stringify(event.payload));
	});
}
EOF

pi --no-session --mode json --model anthropic/claude-sonnet-5-5 -e "$WS/dump.ts" \
  -p "Use the mcp tool: call tool web_search_exa (server exa) with query \
'pi coding agent' and numResults 1. Reply with the first URL only." \
  >"$WS/out.jsonl" 2>"$WS/err"

TOOLS=$(jq -r '.tools[].name' "$WS/payload.json" 2>/dev/null)
fail=0
if grep -qx 'mcp' <<<"$TOOLS"; then echo "PASS mcp gateway declared"; else echo "FAIL mcp gateway declared"; fail=1; fi
PROXIES=$(grep -E '^mcp__' <<<"$TOOLS")
if [ -z "$PROXIES" ]; then echo "PASS no mcp__<server> proxies"; else echo "FAIL proxies declared: $(tr '\n' ' ' <<<"$PROXIES")"; fail=1; fi

CALLS=$(jq -c 'select(.type=="tool_execution_end" and .toolName=="mcp") | .isError' "$WS/out.jsonl")
if grep -qx 'false' <<<"$CALLS"; then echo "PASS mcp call to exa works"; else echo "FAIL mcp call to exa works ($CALLS)"; tail -5 "$WS/err"; fail=1; fi
exit $fail
