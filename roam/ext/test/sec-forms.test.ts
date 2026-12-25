// sec: what common programs print for a secret. The README tells which forms are hidden; here is the proof.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { type TestContext, test } from "node:test";
import * as names from "../../../pi/.pi/agent/sec-lib/names.ts";
import * as redact from "../../../pi/.pi/agent/sec-lib/redact.ts";
import * as spawn from "../../../pi/.pi/agent/sec-lib/spawn.ts";
import { cleaner, cleanResult, type Lib } from "../src/sec.ts";
import { sha } from "./secrets.ts";

const lib = { ...names, ...redact, ...spawn } as unknown as Lib;
const node = (code: string) => `"${process.execPath}" -p '${code}' -- "$SEC_K"`;
const python = (code: string) => `python3 -c 'import html,json,sys,urllib.parse as u; v=sys.argv[1]; print(${code})' "$SEC_K"`;
/** Go's `net/url` has 3 sets of characters that it does not encode. Go itself is not necessary here. */
const go = (plain: RegExp) => (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%[0-7]./g, (code) => (plain.test(decodeURIComponent(code)) ? decodeURIComponent(code) : code));
/** A command, or a function that makes the output. */
const PROGRAMS: Record<string, string | ((value: string) => string)> = {
	plain: `printf '%s\\n' "$SEC_K"`,
	xtrace: `set -x; : "$SEC_K"`,
	printf_q: `printf '%q\\n' "$SEC_K"`,
	declare_p: `declare -p SEC_K`,
	unquoted: `echo $SEC_K`,
	py_json: python("json.dumps(v)"),
	py_quote: python("u.quote(v)"),
	py_quote_none: python(`u.quote(v, safe="")`),
	py_quote_some: python(`u.quote(v, safe="+=")`),
	py_quote_twice: python(`u.quote(u.quote(v, safe=""), safe="")`),
	py_quote_plus: python("u.quote_plus(v)"),
	py_html: python("html.escape(v)"),
	py_repr: python("repr(v)"),
	node_uri: node("encodeURI(process.argv[1])"),
	node_uri_part: node("encodeURIComponent(process.argv[1])"),
	node_escape: node("escape(process.argv[1])"),
	node_url_password: node(`const a = new URL("https://app@db.test/x"); a.password = process.argv[1]; a.href`),
	node_url_search: node(`const a = new URL("https://db.test/x"); a.searchParams.set("q", process.argv[1]); a.href`),
	go_path: go(/[$&+=:@]/),
	go_password: go(/[$&+,;=]/),
	go_query: go(/^$/),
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
	random: { value: "Zk9FQUtF+x3Vd/0mQp7LhT2uYw8nRb5cJs1aGe4iXoA=", parts: ["Zk9FQUtF+x3Vd/0mQp7LhT2uYw8nRb5cJs1aGe4iXoA="], shows: ["xxd_lines"] },
	tildes: { value: "FAKE~secret~value=77", parts: ["FAKE~secret~value=77"], shows: [] },
	password: { value: "Tr0ub4dor9&3xampleLong", parts: ["Tr0ub4dor9", "3xampleLong"], shows: [] },
	key: { value: `-----BEGIN FAKE KEY-----\n${A}\n${B}\n-----END FAKE KEY-----`, parts: [A, B], shows: LINES },
	"key in 1 line": { value: ["-----BEGIN FAKE KEY-----", A, B, "-----END FAKE KEY-----"].join("\\n"), parts: [A, B], shows: LINES },
};
/** 6 characters of a part, also in each form, are a find. */
const finds = (text: string, parts: string[]) =>
	parts.some((part) => Array.from({ length: part.length - 5 }, (_, at) => part.slice(at, at + 6)).some((six) => redact.forms(six).some((form) => text.includes(form))));

/** What the program prints, in the live output and in the result. A command proves on stderr that it had the value. */
function print(program: string | ((value: string) => string), value: string) {
	const entries = [{ name: "K", value }];
	const clean = cleaner(lib, () => entries);
	let raw: string;
	if (typeof program === "function") raw = program(value);
	else {
		const made = lib.secSpawn({ command: `printf %s "$SEC_K" | sha256sum | cut -c1-16 >&2; { ${program}; } 2>&1`, cwd: "", env: { PATH: process.env.PATH } }, entries);
		const { stdout, stderr } = spawnSync("bash", ["-c", made.command], { env: made.env, encoding: "utf8" });
		assert.equal(stderr.trim(), sha(value), "it had the value");
		raw = stdout;
	}
	const live = (raw.match(/[^]{1,7}/g) ?? []).map(clean.push).join("") + clean.end();
	const result = cleanResult(lib, { output: [{ type: "text", text: raw }] } as never, entries) as { output: { text: string }[] } | undefined;
	return { raw, live, result: result?.output[0].text ?? raw };
}

const TOOLS = ["python3", "curl", "openssl", "xxd", "jq"];
const absent = TOOLS.filter((tool) => spawnSync("bash", ["-c", `command -v ${tool}`]).status !== 0);
/** Each program is 1 test. A program that is not on this machine is skipped, with its name. */
async function each(t: TestContext, check: (name: string, printed: ReturnType<typeof print>) => void, value: string) {
	for (const [name, program] of Object.entries(PROGRAMS)) {
		const tool = typeof program === "string" && absent.find((tool) => program.includes(`${tool} `));
		await t.test(name, { skip: tool ? `${tool} is not installed` : false }, () => check(name, print(program, value)));
	}
}

for (const [kind, { value, parts, shows }] of Object.entries(VALUES))
	test(`programs print a ${kind}`, (t) =>
		each(t, (name, { raw, live, result }) => assert.deepEqual([raw, live, result].map((text) => finds(text, parts)), [true, shows.includes(name), shows.includes(name)]), value));

// The parts are too short, thus only the whole value is hidden: as it is, in base64, hex or URL form.
const HIDDEN = ["plain", "unquoted", "basic_header", "base64_lines", "openssl_lines", "xxd_lines", "indent", "grep_n", "crlf", "node_uri_part"];
test("programs print a password that has only short parts: another form shows as it is", (t) =>
	each(t, (name, { raw, live, result }) => {
		if (HIDDEN.includes(name)) for (const text of [live, result]) assert.match(text, /\[sec:K\]/);
		else assert.deepEqual([live, result], [raw, raw]);
	}, `pa ss'FAKE"x&y<z>/+=!é~1`));

/** The result, and the live output cut at each place over 3 chunks. */
function cleans(value: string, text: string, expected: string) {
	const K = [{ name: "K", value }];
	const result = cleanResult(lib, { output: [{ type: "text", text }] } as never, K) as { output: { text: string }[] } | undefined;
	assert.equal(result?.output[0].text ?? text, expected, `the result for ${value}`);
	for (let i = 0; i <= text.length; i++)
		for (let j = i; j <= text.length; j++) {
			const clean = cleaner(lib, () => K);
			assert.equal(clean.push(text.slice(0, i)) + clean.push(text.slice(i, j)) + clean.push(text.slice(j)) + clean.end(), expected, `${value} cut at ${i} and ${j}`);
		}
}

const ONE = "FAKE1111fake1111FAKE";
const TWO = "FAKE2222/fake+2222==";
const IN_1_LINE = ["-----BEGIN FAKE KEY-----", ONE, TWO, "-----END FAKE KEY-----"].join("\\n");
const DB = "postgres://app:Xq9%40FAKEsecret12@db.example.com:5432/app";
test("programs decode a value that is itself coded", async (t) => {
	const programs: [name: string, value: string, program: string, expected: string][] = [
		["printf %b", IN_1_LINE, `printf '%b\\n' "$SEC_K"`, "[sec:K]\n"],
		["a key file", IN_1_LINE, `f=$(mktemp); printf '%b\\n' "$SEC_K" > "$f"; cat "$f"; rm "$f"`, "[sec:K]\n"],
		["1 line of a key file", IN_1_LINE, `printf '%b\\n' "$SEC_K" | sed -n 3p`, "[sec:K]\n"],
		["jq", IN_1_LINE, `printf '{"k":"%s"}' "$SEC_K" | jq -r .k`, "[sec:K]\n"],
		["node, the password of a URL", DB, node("decodeURIComponent(new URL(process.argv[1]).password)"), "Xq9@[sec:K]\n"],
		["python, the password of a URL", DB, python("u.unquote(u.urlparse(v).password)"), "Xq9@[sec:K]\n"],
	];
	for (const [name, value, program, expected] of programs) {
		const tool = absent.find((tool) => program.includes(`${tool} `));
		await t.test(name, { skip: tool ? `${tool} is not installed` : false }, () => {
			const { live, result } = print(program, value);
			assert.deepEqual([live, result], [expected, expected]);
		});
	}
});

test("the decoded text of a value, and its parts, cut at each place", () => {
	const key = IN_1_LINE.replaceAll("\\n", "\n");
	cleans(IN_1_LINE, `a ${key} b`, "a [sec:K] b");
	cleans(IN_1_LINE, `a ${ONE}\n b ${TWO}`, "a [sec:K]\n b [sec:K]");
	cleans(IN_1_LINE.replaceAll("\\n", "\\\\n"), `a ${ONE} b`, "a [sec:K] b"); // coded 2 times
	cleans(`${ONE}\\r\\n${TWO}`, `a ${ONE}\r\n${TWO} b`, "a [sec:K] b");
	cleans(String.raw`q\tFAKEtabs12\\nFAKEback12\"FAKEquot12`, `a q\tFAKEtabs12\\nFAKEback12"FAKEquot12 b`, "a [sec:K] b");
	cleans(String.raw`x\bFAKEfake12\fFAKEfake34`, "a x\bFAKEfake12\fFAKEfake34 b", "a [sec:K] b");
	for (const slash of ["/", "\\/"]) cleans(String.raw`x\u003A1234\/5678`, `a x:1234${slash}5678 b`, "a [sec:K] b");
	cleans(String.raw`x\\u003A1234\\/5678`, "a x:1234/5678 b", "a [sec:K] b"); // JSON in JSON
	cleans("x%40FAKE+12", "a x@FAKE+12 b", "a [sec:K] b");
	cleans("a%40b%40c%40de", "a a@b@c@de b", "a [sec:K] b"); // 8 characters
	cleans(String.raw`x\u0040FAKEfake12`, "a x@FAKEfake12 b", "a [sec:K] b");
	cleans(String.raw`x\nFAKEabcd\/FAKEefgh`, "a FAKEabcd/FAKEefgh b", "a [sec:K] b"); // JSON
	cleans(String.raw`x\nFAKEabcd\/FAKEefgh`, String.raw`a FAKEabcd\/FAKEefgh b`, String.raw`a [sec:K]\[sec:K] b`); // printf %b
	cleans(DB, "app:Xq9@FAKEsecret12", "app:Xq9@[sec:K]");
	cleans(DB.replace("%", "%25"), "app:Xq9@FAKEsecret12", "app:Xq9@[sec:K]");
	cleans("p%C3%A9FAKEsecret12", "a p\u00e9FAKEsecret12 b", "a [sec:K] b");
	cleans("x%21FAKEsecret+FAKEsecond", "a FAKEsecret FAKEsecond b", "a [sec:K] [sec:K] b");
});

test("a value with `%` or a backslash that is no code, and a short decoded part", () => {
	for (const value of ["100%no-FAKE%zz-code%4", String.raw`FAKE\q-code\u12-end\ `.trimEnd(), String.raw`FAKE\ud83dFAKEfake12`, "FAKE%FFFAKEfake12"]) {
		cleans(value, `a ${value} b`, "a [sec:K] b");
		cleans(value, "100% of code\\q", "100% of code\\q");
	}
	cleans(String.raw`FAKE\ud83dFAKEfake12`, "a FAKEfake12 b", "a [sec:K] b");
	cleans("FAKE%FFFAKEfake12", "a FAKEfake12 b", "a [sec:K] b");
	for (const slash of ["/", "\\/"]) cleans(String.raw`a\n123456\N\/76543`, `a\n123456\\N${slash}76543`, "[sec:K]"); // jq, printf %b
	for (const value of ["secret%0A", String.raw`x\nsecret\nFAKEfake12`]) cleans(value, "a secret b", "a secret b");
});

test("a part that ends in a URL code: the code is hidden whole", () => {
	for (const code of ["=", "%3D", "%3d", "%253D"]) cleans("FAKEfake12=", `a FAKEfake12${code} b`, "a [sec:K] b");
});

test("a part with each set of its characters in URL form, 1 or 2 times, cut at each place", () => {
	const value = "+FAKE/ab=cd~ef";
	const K = [{ name: "K", value: `é${value}é` }];
	const codes = [...value].flatMap((c, at) => (/[+/=~]/.test(c) ? [at] : []));
	for (let set = 0; set < 1 << codes.length; set++)
		for (const percent of ["%", "%25"])
			for (const lower of [false, true]) {
				const code = (c: string) => percent + (lower ? c.charCodeAt(0).toString(16) : c.charCodeAt(0).toString(16).toUpperCase());
				const form = [...value].map((c, at) => ((set >> codes.indexOf(at)) & 1 && codes.includes(at) ? code(c) : c)).join("");
				const text = `50%${form}%2`;
				assert.deepEqual(cleanResult(lib, { output: [{ type: "text", text }] } as never, K), { output: [{ type: "text", text: "50%[sec:K]%2" }] }, form);
				for (let i = 0; i <= text.length; i++)
					for (let j = i; j <= text.length; j++) {
						const clean = cleaner(lib, () => K);
						assert.equal(clean.push(text.slice(0, i)) + clean.push(text.slice(i, j)) + clean.push(text.slice(j)) + clean.end(), "50%[sec:K]%2", `${form} cut at ${i} and ${j}`);
					}
			}
	const both = [{ name: "SHORT", value: "FAKE-abcd" }, { name: "LONG", value: "FAKE-abcd/efgh" }];
	assert.deepEqual(cleanResult(lib, { output: [{ type: "text", text: "FAKE-abcd%252Fefgh FAKE-abcd%2Fx FAKE-abcdFAKE-abcd%2Fefgh" }] } as never, both), { output: [{ type: "text", text: "[sec:LONG] [sec:SHORT]%2Fx [sec:SHORT][sec:LONG]" }] });
	const clean = cleaner(lib, () => K);
	assert.equal(clean.push("100% 5%2B5 %41"), "100% 5%2B5 %41", "a code that is not in a value does not wait or change");
});
