#!/usr/bin/env bash
# Pi anthropic provider: keep stop_details.category on refusals
#
# Bug: On stop_reason "refusal", mapStopReason() copies only
#      stop_details.explanation into errorMessage and drops
#      stop_details.category (frontier_llm, cyber, bio, ...), so
#      refusals cannot be classified from TUI or session logs.
#
# Patch: append " [refusal category: <category>]" to errorMessage.
#        Suffix does not match RETRYABLE_PROVIDER_ERROR_PATTERN.
#
# Shipped as sed, not .patch: target is a 26KB minified line.
#
# Apply after pi update (idempotent):
#   bash ~/.pi/patches/pi-refusal-category.sh
#
# Verify:
#   cd ~/.pi/agent && node acm-lib/node_modules/vitest/vitest.mjs run __tests__/pi-refusal-category.test.ts
#
# Upstream: earendil-works/pi mapStopReason should surface stop_details.category.
set -euo pipefail

root="${PI_ROOT:-$(dirname "$(which pi)")/../@earendil-works/pi-coding-agent}"
f="$(ls "$root"/dist/bundle/chunks/anthropic-messages-*.js)"
old='errorMessage:stopDetails?.explanation||"The model refused to complete the request"}'
new='errorMessage:(stopDetails?.explanation||"The model refused to complete the request")+(stopDetails?.category?` [refusal category: ${stopDetails.category}]`:"")}'

if grep -qF 'refusal category:' "$f"; then echo "already patched: $f"; exit 0; fi
grep -qF "$old" "$f" || { echo "target not found, pi changed: $f" >&2; exit 1; }
cp "$f" "$f.orig"
python3 - "$f" "$old" "$new" <<'EOF'
import sys
p, old, new = sys.argv[1:]
s = open(p).read()
assert s.count(old) == 1
open(p, "w").write(s.replace(old, new))
EOF
echo "patched: $f (backup: $f.orig)"
