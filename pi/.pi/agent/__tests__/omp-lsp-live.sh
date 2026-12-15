#!/usr/bin/env bash
# Spec: after pi edits a file and adds an error, the edit tool result
# must contain "LSP diagnostics" with that new finding.
#   ts : TS2322 (string assigned to number)            [tsc --lsp]
#   sh : SC2086 (unquoted $1)                          [bash-language-server]
#   go : string assigned to int                        [gopls]
#   py : string assigned to int                        [basedpyright]
#   py : F401 unused import                            [ruff server]
#   py : no strict-only noise (reportAny/reportUnknown*) [basedpyright standard]
#   tf : unexpected attribute in a variable block      [terraform-ls]
#        Known gap: terraform-ls sends nothing for a clean file, and
#        pi-lsp then drops it. So the tf probe starts with one error.
# Costs one model call. Run: bash __tests__/omp-lsp-live.sh
set -uo pipefail
WS=$(mktemp -d /tmp/omp-lsp.XXXX)
OUT=$WS.jsonl
trap 'rm -rf "$WS"' EXIT
cd "$WS" || exit 1

printf 'export const ok = 1;\n// PLACEHOLDER\n' >p.ts
printf '#!/usr/bin/env bash\necho start\n# PLACEHOLDER\n' >p.sh
printf 'module probe\n\ngo 1.22\n' >go.mod
printf 'package probe\n\n// PLACEHOLDER\n' >p.go
printf '[project]\nname = "probe"\n' >pyproject.toml
printf 'x = 1\n# PLACEHOLDER\n' >p.py
printf 'variable "a" {\n  type = string\n  old = 1\n  # PLACEHOLDER\n}\n' >p.tf

pi --no-session --mode json -t read,edit -p "Use the edit tool one time per file. \
Replace the placeholder comment line, and do nothing else. Do not fix any errors.
- p.ts: export const n: number = \"x\";
- p.sh: rm \$1
- p.go: var N int = \"x\"
- p.py: three lines: 'import os' and 'n: int = \"x\"' and 'def f(a): return a.b'
- p.tf: typo = 1" >"$OUT" 2>"$WS.err"

RESULTS=$(jq -r 'select(.type=="tool_execution_end" and .toolName=="edit")
  | .result.content[]? | select(.type=="text") | .text' "$OUT")

fail=0
check() { # name pattern
  if grep -qE "$2" <<<"$RESULTS"; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi
}
check "ts  TS2322"        'p\.ts.*\[typescript\].*2322'
check "sh  SC2086"        'p\.sh.*\[bash\].*SC2086'
check "go  assign"        'p\.go.*\[go\].*cannot use'
check "py  types"         'p\.py.*\[basedpyright\].*not assignable'
check "py  F401"          'p\.py.*\[ruff\].*F401'
if grep -qE 'reportAny|reportUnknown|reportMissingParameterType' <<<"$RESULTS"; then
  echo "FAIL py  no strict noise"; fail=1; else echo "PASS py  no strict noise"; fi
check "tf  attribute"     'p\.tf:4:.*\[terraform\].*"typo" is not expected'
[ $fail = 0 ] || { echo "--- edit results ---"; echo "$RESULTS"; tail -5 "$WS.err"; rm -f "$OUT" "$WS.err"; }
rm -f "$OUT" "$WS.err"
exit $fail
