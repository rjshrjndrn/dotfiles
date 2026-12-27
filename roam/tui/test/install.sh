#!/bin/bash
# The install of ../../README.md with the real `pi-roam`: the server, a token and the 3 plugins, then acm in a session.
# It does this 2 times: with and without `rg` in the PATH of the shell that starts the server. exit 1 on a FAIL.
# `pi-roam` finds its server by the home folder, so the script makes a new home, and it stops if a path is outside of it.
here=$(cd "$(dirname "$0")" && pwd) roam=$(cd "$(dirname "$0")/../.." && pwd) fail=0
top=$(realpath "$(mktemp -d)") node=$(dirname "$(command -v node)")
unset "${!XDG_@}"
check() { if [ "$1" = 0 ]; then echo "PASS $2"; else echo "FAIL $2"; fail=1; return 1; fi; }
pi_roam() { HOME="$home" PATH="$path" timeout 120 "$roam/node_modules/.bin/pi-roam" "$@" 2>&1; }
end() { [ -z "$home" ] || pi_roam stop; rm -rf "$top"; }
home='' && trap end EXIT

# The programs of this machine without rg, and rg alone.
mkdir "$top/bin" "$top/rg"
ln -s /usr/bin/* "$top/bin" && rm -f "$top/bin/rg" && ln -s "$(command -v rg)" "$top/rg/rg" || exit 1
# The test model of Roam, as a plugin that can be installed: a name outside of `pi.` and a version.
cp -r "$roam/node_modules/@earendil-works/pi-roam/src/api/v1/testing/faux-model-provider" "$top/faux" && ln -s "$roam/node_modules" "$top/node_modules" || exit 1
jq '.name = "roamtui.test-model" | .version = "0.1.0"' "$top/faux/plugin.json" >"$top/plugin.json" && mv "$top/plugin.json" "$top/faux/" || exit 1
sed -i 's/plugin("pi.test-model-provider")/plugin("roamtui.test-model")/' "$top/faux/contract.ts"
for case in with without; do
	home="$top/$case" path="$node:$top/bin"
	[ $case = without ] || path="$path:$top/rg"
	port=$(node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')
	mkdir -p "$home/.config/pi/server/default" "$home/work"
	echo "{\"port\": $port}" >"$home/.config/pi/server/default/pi.json"
	# An old session of pi in the folder where the agent works.
	old="$home/.pi/agent/sessions/-$(tr / - <<<"$home/work")--"
	mkdir -p "$old"
	echo '{"type":"message","timestamp":"2026-01-01T00:00:00Z","message":{"role":"user","content":"The zebra is in the barn"}}' >"$old/old.jsonl"

	echo "== $case rg"
	paths=$(pi_roam paths); echo "$paths" | sed "s|$top|TMP|g"
	outside=$(grep -o '/[^ ,]*' <<<"$paths" | grep -v "^$home/") && { echo "FAIL a path is outside of the new home: $outside"; exit 1; }
	pi_roam status; [ $? = 0 ] && { echo "FAIL a server runs before the start"; exit 1; }
	link=$(pi_roam | grep -o 'http[^ ]*#.*'); case $link in *:$port/*) check 0 "the server is on its own port" ;; *) echo "FAIL no link on port $port"; exit 1 ;; esac
	for plugin in tree tla-gate ext; do pi_roam plugin install "$roam/$plugin" --yes >"$home/$plugin.log"; check $? "plugin install $plugin" || tail -5 "$home/$plugin.log"; done
	pi_roam plugin list | grep yours; [ "$(pi_roam plugin list | grep yours | grep -c ' on ')" = 3 ]; check $? "3 plugins are on"
	pi_roam plugin install "$top/faux" --yes >"$home/faux.log"; check $? "the test model" || tail -5 "$home/faux.log"
	printf '{"token":"%s"}' "${link#*#}" | curl -sS --max-time 20 --json @- "${link%#*}" | jq -er .token >"$home/token"; check $? "a token for the terminal"
	PI_ROAM_TOKEN=$(cat "$home/token") timeout 120 node "$here/install.mjs" "ws://127.0.0.1:$port/chord" "$home/work" "$case"; check $? "acm works $case rg"
	pi_roam stop; check $? "the server stops"; home=''
done
exit $fail
