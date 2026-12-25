#!/usr/bin/env bash
# Checks each .cfg and compares the result with its first line, "expect: ok" or "expect: <the rule that must fail>".
cd "$(dirname "$0")" || exit 1
EV=${EVERYSTATE:-$HOME/dotfiles/pi/.pi/agent/tla-gate-lib/node_modules/everystate/native/linux-x64/everystate}
"$EV" pcal --check TreeMove.tla || exit 1
bad=0
for cfg in *.cfg; do
	want=$(sed -n '1s/.*expect: //p' "$cfg")
	json=$("$EV" -workers auto -json -config "$cfg" TreeMove.tla)
	got=$(jq -r '.name // .status' <<<"$json")
	[ -n "$want" ] && [ "$got" = "$want" ] && ok=pass || { ok=FAIL bad=1; }
	printf '%-4s %-18s expected %-11s got %-11s %s states\n' "$ok" "${cfg%.cfg}" "$want" "$got" "$(jq -r .distinct <<<"$json")"
done
exit $bad
