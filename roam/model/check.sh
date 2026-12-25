#!/usr/bin/env bash
# Checks each .cfg and compares the result with its first line, "expect: ok" or "expect: <the rule that must fail>".
# <Module>-<name>.cfg belongs to <Module>.tla; a name without "-" belongs to TreeMove.tla.
# "check.sh all" also checks the *Big.cfg: the same rules at larger limits. Do that after a change of a .tla.
cd "$(dirname "$0")" || exit 1
EV=${EVERYSTATE:-$(git rev-parse --show-toplevel)/pi/.pi/agent/tla-gate-lib/node_modules/everystate/native/linux-x64/everystate}
for spec in *.tla; do "$EV" pcal --check "$spec" || exit 1; done
bad=0
for cfg in *.cfg; do
	[[ $cfg == *Big.cfg && $1 != all ]] && continue
	case $cfg in *-*) spec=${cfg%%-*}.tla ;; *) spec=TreeMove.tla ;; esac
	want=$(sed -n '1s/.*expect: //p' "$cfg")
	json=$("$EV" -workers auto -json -config "$cfg" "$spec")
	got=$(jq -r '.name // .status' <<<"$json")
	[ -n "$want" ] && [ "$got" = "$want" ] && ok=pass || { ok=FAIL bad=1; }
	printf '%-4s %-22s expected %-18s got %-18s %s states\n' "$ok" "${cfg%.cfg}" "$want" "$got" "$(jq -r .distinct <<<"$json")"
done
exit $bad
