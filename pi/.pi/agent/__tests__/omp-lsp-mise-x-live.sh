#!/usr/bin/env bash
# Spec: a server entry with command "mise x <tool>@<pin> -- <server>"
# installs the server on first use, inside a pi session, and the edit
# result shows its diagnostics.
#   md : broken link to missing.md                     [markdown = marksman]
# The test uses an empty MISE_DATA_DIR, so the install is cold.
# Known gap: marksman sends nothing for a clean file, and pi-lsp then
# drops it. So the md probe starts with one broken link.
# Costs one model call and one download. Run: bash __tests__/omp-lsp-mise-x-live.sh
set -uo pipefail
PI=$(mise which pi)
NODE=$(mise which node)
WS=$(mktemp -d /tmp/omp-lsp-mx.XXXX)
trap 'rm -rf "$WS"' EXIT
mkdir -p "$WS/repo" "$WS/mise-data"
cd "$WS/repo" || exit 1
git init -q

printf '# Probe\n\nsee [[old-missing]]\n<!-- PLACEHOLDER -->\n' >p.md

fail=0
check() { # name pattern text
  if grep -qE "$2" <<<"$3"; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi
}
check "cold: no marksman before" '^$' "$(find "$WS/mise-data" -path '*marksman*' -type f | head -1)"

start=$(date +%s)
PATH="$(dirname "$NODE"):$(dirname "$PI"):$PATH" MISE_DATA_DIR="$WS/mise-data" \
  "$PI" --no-session --mode json -t read,edit -p "In p.md replace the line \
'<!-- PLACEHOLDER -->' with: see [x](missing.md) \
Do nothing else. Do not fix any errors." >"$WS/out.jsonl" 2>"$WS/err.log"
echo "pi run took $(( $(date +%s) - start ))s"

RESULTS=$(jq -r 'select(.type=="tool_execution_end" and .toolName=="edit")
  | .result.content[]? | select(.type=="text") | .text' "$WS/out.jsonl")

check "md  broken link" "p\.md:4:.*\[markdown\].*non-existent document 'missing\.md'" "$RESULTS"
check "installed on demand" 'marksman' "$(find "$WS/mise-data" -path '*marksman*' -type f | head -1)"
[ $fail = 0 ] || { echo "--- edit results ---"; echo "$RESULTS"; tail -5 "$WS/err.log"; }
exit $fail
