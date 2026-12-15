#!/usr/bin/env bash
# Spec: pi/.pi/agent/tsconfig.json lets tsc (and so the lsp) see the real pi types.
#   1. No "Cannot find module" (TS2307) for pi packages, typebox, node:* or vitest.
#   2. A real type error against a pi type is found (types are real, not any).
#   3. The files in CLEAN have no type errors.
# Uses the same tsc as the lsp table. No model call. Run: make pi-tsconfig-test
set -uo pipefail
AGENT=$(cd "$(dirname "$0")/.." && pwd -P)
TSC=(mise x npm:typescript@7.0.2 -- tsc)  # keep in step with omp-lib/lsp-servers.toml
PROBE=$AGENT/omp-lib/__tsprobe.ts
trap 'rm -f "$PROBE"' EXIT

cat >"$PROBE" <<'EOF'
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
export const probe: ExtensionAPI = 1;
EOF

OUT=$("${TSC[@]}" --noEmit -p "$AGENT/tsconfig.json" 2>&1)

fail=0
check() { # name ok-if-true
  if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi
}
MISSING=$(grep -E "TS2307|TS5057|TS5058" <<<"$OUT" | grep -E "@earendil-works/|'typebox|'node:|'vitest'|tsconfig" || true)
check "tsconfig found, pi modules resolve" '[ -z "$MISSING" ]'
check "real type error found" 'grep -qE "__tsprobe\.ts.*TS2322.*ExtensionAPI" <<<"$OUT"'
# 3. Files that must stay free of type errors. Add a file here when it is clean.
CLEAN=(omp-lib/lsp-collapse.ts)
for f in "${CLEAN[@]}"; do
  if grep -qF "$f(" <<<"$OUT"; then echo "FAIL no type errors: $f"; fail=1; grep -F "$f(" <<<"$OUT" | head -3
  else echo "PASS no type errors: $f"; fi
done
[ $fail = 0 ] || { echo "--- tsc (first 15 matching lines) ---"; { echo "$MISSING"; grep __tsprobe <<<"$OUT"; } | head -15; }
exit $fail
