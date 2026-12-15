#!/usr/bin/env bash
# Spec: after pi edits a file and adds an error, the edit tool result
# must contain "LSP diagnostics" with that new finding.
#   TS : type error TS2322 (string assigned to number)
#   sh : shellcheck SC2086 (unquoted $1)
set -uo pipefail
cd ~/dotfiles
TS=__lsp_probe.ts
SH=__lsp_probe.sh
OUT=/tmp/pilsp-out.jsonl
trap 'rm -f "$TS" "$SH"' EXIT

printf 'export const ok = 1;\n// PLACEHOLDER\n' >"$TS"
printf '#!/usr/bin/env bash\necho start\n# PLACEHOLDER\n' >"$SH"

pi --no-session --mode json -t read,edit -p "Use the edit tool two times. \
In $TS replace the line '// PLACEHOLDER' with: export const n: number = \"x\"; \
In $SH replace the line '# PLACEHOLDER' with: rm \$1 \
Do nothing else. Do not fix any errors." >"$OUT" 2>/tmp/pilsp-err.log

# Collect the text of all edit tool results.
RESULTS=$(jq -r 'select(.type=="tool_execution_end" and .toolName=="edit")
  | .result.content[]? | select(.type=="text") | .text' "$OUT")

fail=0
check() { # name pattern
  if grep -qE "$2" <<<"$RESULTS"; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi
}
check "edit ran"             'Successfully|replaced|edited|Updated'
check "diagnostics section"  'LSP diagnostics'
check "TS2322 in .ts"        "$TS.*(2322|not assignable)"
check "SC2086 in .sh"        "$SH.*(2086|[Dd]ouble quote)"
exit $fail
