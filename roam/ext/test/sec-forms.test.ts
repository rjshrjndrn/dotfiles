// sec: what 22 programs print for a secret. The README tells which forms are hidden; here is the proof.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import * as names from "../../../pi/.pi/agent/sec-lib/names.ts";
import * as redact from "../../../pi/.pi/agent/sec-lib/redact.ts";
import * as spawn from "../../../pi/.pi/agent/sec-lib/spawn.ts";
import { cleaner, cleanResult, type Lib } from "../src/sec.ts";
import { sha } from "./secrets.ts";

const lib = { ...names, ...redact, ...spawn } as unknown as Lib;
const PROGRAMS: Record<string, string> = {
	plain: `printf '%s\\n' "$SEC_K"`,
	xtrace: `set -x; : "$SEC_K"`,
	printf_q: `printf '%q\\n' "$SEC_K"`,
	declare_p: `declare -p SEC_K`,
	unquoted: `echo $SEC_K`,
	py_json: `python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$SEC_K"`,
	py_quote: `python3 -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1]))' "$SEC_K"`,
	py_quote_plus: `python3 -c 'import urllib.parse,sys; print(urllib.parse.quote_plus(sys.argv[1]))' "$SEC_K"`,
	py_html: `python3 -c 'import html,sys; print(html.escape(sys.argv[1]))' "$SEC_K"`,
	py_repr: `python3 -c 'import sys; print(repr(sys.argv[1]))' "$SEC_K"`,
	curl_urlencode: `curl -sG --data-urlencode "q=$SEC_K" -o /dev/null -w '%{url_effective}\\n' file:///dev/null`,
	basic_header: `printf 'user:%s' "$SEC_K" | base64 -w0; echo`,
	base64_lines: `printf '%s' "$SEC_K" | base64`,
	openssl_lines: `printf '%s' "$SEC_K" | openssl base64`,
	xxd_lines: `printf '%s' "$SEC_K" | xxd -p`,
	jq_sh: `jq -rn --arg v "$SEC_K" '$v|@sh'`,
	jq_html: `jq -rn --arg v "$SEC_K" '$v|@html'`,
	jq_uri: `jq -rn --arg v "$SEC_K" '$v|@uri'`,
	jq_json: `jq -an --arg v "$SEC_K" '$v'`,
	indent: `printf '%s\\n' "$SEC_K" | sed 's/^/    /'`,
	grep_n: `printf '%s\\n' "$SEC_K" | grep -n .`,
	crlf: `printf '%s\\n' "$SEC_K" | sed 's/$/\\r/'`,
};
const LINES = ["base64_lines", "openssl_lines", "xxd_lines"];
const A = "AAAAfakefakefake1111fakefakefake1111fakefakefake1111fakefakefake1111";
const B = "BBBBfakefakefake2222fakefakefake2222fakefakefake2222fakefakefake2222";
/** `parts`: what must stay hidden. `shows`: the programs that show some of it. */
const VALUES: Record<string, { value: string; parts: string[]; shows: string[] }> = {
	token: { value: "hunter2-FAKE-9f8e7d6c5b4a", parts: ["hunter2-FAKE-9f8e7d6c5b4a"], shows: [] },
	cloud: { value: "wJalrXUtn+EMI/K7MDENG+bPxRfiCY/FAKE==", parts: ["wJalrXUtn+EMI/K7MDENG+bPxRfiCY/FAKE=="], shows: ["xxd_lines"] },
	password: { value: "Tr0ub4dor9&3xampleLong", parts: ["Tr0ub4dor9", "3xampleLong"], shows: [] },
	key: { value: `-----BEGIN FAKE KEY-----\n${A}\n${B}\n-----END FAKE KEY-----`, parts: [A, B], shows: LINES },
};
/** 6 characters of a part, also in each form, are a find. */
const finds = (text: string, parts: string[]) =>
	parts.some((part) => Array.from({ length: part.length - 5 }, (_, at) => part.slice(at, at + 6)).some((six) => redact.forms(six).some((form) => text.includes(form))));

/** What the program prints, in the live output and in the result. The program proves on stderr that it had the value. */
function print(program: string, value: string) {
	const entries = [{ name: "K", value }];
	const made = lib.secSpawn({ command: `printf %s "$SEC_K" | sha256sum | cut -c1-16 >&2; { ${program}; } 2>&1`, cwd: "", env: { PATH: process.env.PATH } }, entries);
	const { stdout, stderr } = spawnSync("bash", ["-c", made.command], { env: made.env, encoding: "utf8" });
	assert.equal(stderr.trim(), sha(value), `${program}: it had the value`);
	const clean = cleaner(lib, () => entries);
	const chunks = stdout.match(/[^]{1,7}/g) ?? [];
	const live = chunks.map(clean.push).join("") + clean.end();
	const result = cleanResult(lib, { output: [{ type: "text", text: stdout }] } as never, entries) as { output: { text: string }[] } | undefined;
	return { raw: stdout, live, result: result?.output[0].text ?? stdout };
}

for (const [kind, { value, parts, shows }] of Object.entries(VALUES))
	test(`22 programs print a ${kind}`, () => {
		const found = { raw: [] as string[], live: [] as string[], result: [] as string[] };
		for (const [name, program] of Object.entries(PROGRAMS))
			for (const [where, text] of Object.entries(print(program, value))) if (finds(text, parts)) found[where as "raw"].push(name);
		assert.deepEqual(found, { raw: Object.keys(PROGRAMS), live: shows, result: shows });
	});

test("22 programs print a password that has only short parts: another form shows as it is", () => {
	const as = Object.entries(PROGRAMS).map(([name, program]) => [name, print(program, `pa ss'FAKE"x&y<z>/+=!é~1`)] as const);
	const same = as.filter(([, { raw, live }]) => live === raw);
	assert.deepEqual(same.map(([name]) => name).sort(), ["curl_urlencode", "declare_p", "jq_html", "jq_json", "jq_sh", "jq_uri", "printf_q", "py_html", "py_json", "py_quote", "py_quote_plus", "py_repr", "xtrace"]);
	for (const [name, { live, result }] of as) assert.ok(live.includes("[sec:K]") !== same.some(([other]) => other === name) && result.includes("[sec:K]") === live.includes("[sec:K]"), name);
});
