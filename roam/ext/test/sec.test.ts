// sec: a secret goes only into the environment of `bash`. ../model/Sec.tla has the rules; sec-scan.test.ts looks for leaks.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { sanitizeOutput } from "@earendil-works/chord/output";
import * as names from "../../../pi/.pi/agent/sec-lib/names.ts";
import * as redact from "../../../pi/.pi/agent/sec-lib/redact.ts";
import * as spawn from "../../../pi/.pi/agent/sec-lib/spawn.ts";
import { Secrets } from "../contract.ts";
import { cleaner, cleanResult as cleanOf, type Lib, memory, plain, sec, secrets as serve } from "../src/sec.ts";
import { Fill, Fork } from "../../tree/contract.ts";
import { TREE } from "../../tui/test/fixture.ts";
import { copyOfExt, EXT, open, SPAWN, textOf, until } from "./open.ts";
import { hostOf, PROVE, secretsOf, sha } from "./secrets.ts";

const V = "hunter2-FAKE-9f8e7d6c5b4a";
const INNER = "FAKE-9f8e7d6c";
const ODD = `one-FAKE "q'u$o\`te\\ .*+?^\${}()|[]\r\nsecond line\t#end`;
const bash = (command: string, more = {}) => callAnswer("bash", { command, ...more });

const lib = { ...names, ...redact, ...spawn } as unknown as Lib;
const cleanResult = (result: unknown, entries: redact.Entry[]) => cleanOf(lib, result as never, entries);

/** What comes out for these chunks. */
function through(chunks: string[], entries: { name: string; value: string }[]) {
	const clean = cleaner(lib, () => entries);
	return [...chunks.map(clean.push), clean.end()];
}

test("the cleaner: a value cut at each place over 3 chunks", () => {
	for (const value of [V, ODD]) {
		const text = `a ${value} b`;
		for (let i = 0; i <= text.length; i++)
			for (let j = i; j <= text.length; j += 3) {
				const out = through([text.slice(0, i), text.slice(i, j), text.slice(j)], [{ name: "K", value }]).join("");
				assert.equal(out, "a [sec:K] b", `cut at ${i} and ${j}`);
			}
	}
});

test("the cleaner: each form of a value, cut at each place", () => {
	for (const value of [V, ODD])
		for (const form of redact.forms(value))
			for (let i = 0; i <= form.length; i++) assert.equal(through([form.slice(0, i), form.slice(i)], [{ name: "K", value }]).join(""), "[sec:K]", `${form} cut at ${i}`);
});

test("the cleaner: each part of 8 or more plain characters is hidden too, cut at each place over 3 chunks", () => {
	assert.deepEqual(redact.pieces("1234567 12345678 a._~+/=- é123456789é"), ["12345678", "a._~+/=-", "123456789"]);
	assert.deepEqual(redact.pieces("pa ss word"), []);
	const K = [{ name: "K", value: "PRIVATE Tr0ub4dor9&\x1b[1m3xampleLong" }];
	const text = "PRIVATE 3xampleLong Tr0ub4dor";
	for (let i = 0; i <= text.length; i++)
		for (let j = i; j <= text.length; j++) assert.equal(through([text.slice(0, i), text.slice(i, j), text.slice(j)], K).join(""), "PRIVATE [sec:K] Tr0ub4dor", `cut at ${i} and ${j}`);
	assert.deepEqual(cleanResult({ output: [], details: { "3xampleLong": text } }, K), { output: [], details: { "[sec:K]": "PRIVATE [sec:K] Tr0ub4dor" } });
});

test("the cleaner: what Roam removes from the output later does not join a value again", () => {
	const K = [{ name: "K", value: V }];
	const [a, b] = [V.slice(0, 9), V.slice(9)];
	for (const between of ["\x1b[01;31m\x1b[K", "\x1b]0;a title of a window\x07", "\x1b(B", "\x00", "\r", "\ufff9"]) {
		const text = `${a}${between}${b}.`;
		for (let i = 0; i <= text.length; i++) assert.equal(through([text.slice(0, i), text.slice(i)], K).join(""), "[sec:K].", JSON.stringify([between, i]));
	}
});

test("the cleaner: a value that ends as it starts, and a value that is given between 2 chunks", () => {
	const value = "FAKE-xyz-FAKE";
	const entries = [{ name: "K", value }];
	const clean = cleaner(lib, () => entries);
	assert.equal(clean.push(value), "[sec:K]");
	entries.push({ name: "L", value: V });
	assert.equal(clean.push(V) + clean.end(), "[sec:L]");
});

test("the cleaner: only text that can start a value waits", () => {
	const key = `-----BEGIN KEY-----\n${"FAKEkey9".repeat(400)}`;
	const clean = cleaner(lib, () => [{ name: "K", value: key }]);
	assert.equal(clean.push("hello\n"), "hello\n");
	assert.equal(clean.push(`more ${key.slice(0, 40)}`), "more ");
	assert.equal(clean.push("other"), "[sec:K] [sec:K]\nFAKEkey9FAKEkey9FAKEother");
	assert.equal(clean.push(key) + clean.push("."), "[sec:K].");
});

test("the cleaner: an escape sequence without its end does not hide the end of a value from it", () => {
	const value = "FAKE-value///";
	assert.equal(through(["FAKE-value\x1b///"], [{ name: "K", value }]).join(""), "[sec:K]");
});

test("the copy of Roam's `sanitizeOutput` does the same", () => {
	const parts = ["\x1b", "[", "]", "0;", "m", "(", "B", "\x07", "\\", "P", "a", "\r", "\n", "\t", "\0", "\x7f", "\ufffa", "é"];
	for (const a of parts) for (const b of parts) for (const c of parts) for (const d of parts) assert.equal(plain(`x\x1b${a}${b}${c}${d}y`), sanitizeOutput(`x\x1b${a}${b}${c}${d}y`));
});

test("the cleaner: values in values, encodings, spaces at the ends, and no wait at the end", () => {
	const both = [{ name: "IN", value: INNER }, { name: "K", value: V }];
	assert.equal(through([`${V} ${INNER}`], both).join(""), "[sec:K] [sec:IN]");
	const forms = [JSON.stringify(ODD).slice(1, -1), Buffer.from(ODD).toString("base64"), Buffer.from(ODD).toString("hex"), encodeURIComponent(ODD)];
	for (const form of forms) assert.match(through([form], [{ name: "K", value: ODD }]).join(""), /^\[sec:K\].{0,4}$/, form);
	assert.equal(through([`<${V}>`], [{ name: "K", value: `  ${V}\n` }]).join(""), "<[sec:K]>");
	assert.deepEqual(through([V.slice(0, 5)], [{ name: "K", value: V }]), ["", V.slice(0, 5)]);
	assert.deepEqual(through(["a\x1b[1mb", "c"], []), ["ab", "c", ""]);
});

test("1 matcher for each set of values: it is slow to make", () => {
	let count = 0;
	const counted = { ...lib, matcher: (entries: redact.Entry[]) => (count++, redact.matcher(entries)) };
	const entries = [{ name: "K", value: V }];
	const result = { output: [{ type: "text", text: V }, { type: "text", text: "x" }] } as never;
	const cleaners = [cleaner(counted, () => entries), cleaner(counted, () => entries)];
	for (let n = 0; n < 3; n++) for (const clean of cleaners) clean.push(V);
	for (let n = 0; n < 3; n++) cleanOf(counted, result, entries);
	assert.equal(count, 1);
	entries.push({ name: "L", value: "second-FAKE-value-77" });
	assert.equal(cleaners[0].push("second-FAKE-value-77"), "[sec:L]");
	assert.deepEqual(cleanOf(counted, result, entries)?.output[0], { type: "text", text: "[sec:K]" });
	assert.equal(count, 2);
});

test("a result: each text and each key is clean, and a result that cannot be cleaned is not shown", () => {
	const K = [{ name: "K", value: V }];
	const result = { isError: true, output: [{ type: "text", text: `x${V}` }], details: { [V]: [V, 1, null] }, diagnostics: [{ message: V }] };
	assert.deepEqual(cleanResult(result, K), {
		isError: true,
		output: [{ type: "text", text: "x[sec:K]" }],
		details: { "[sec:K]": ["[sec:K]", 1, null] },
		diagnostics: [{ message: "[sec:K]" }],
	});
	assert.equal(cleanResult({ output: [{ type: "text", text: "plain" }] }, K), undefined, "no change: Roam keeps its own");
	assert.equal(cleanResult(result, []), undefined);
	const bad = Object.defineProperty({ output: [] }, "details", { enumerable: true, get: () => { throw new Error(V); } });
	const shown = cleanResult(bad, K);
	assert.equal(shown?.isError, true);
	assert.match(JSON.stringify(shown), /cannot be cleaned/);
	assert.ok(!JSON.stringify(shown).includes(V));
});

test("the values stay when Roam loads the plugin again in the same worker", async () => {
	const again = (await import(`${"../src/sec.ts"}?again`)) as { memory: typeof memory };
	assert.equal(again.memory(), memory());
});

test("a value that comes and goes while a command reads the names: the command does not run empty", async (t) => {
	const { held, every } = memory();
	t.after(() => every.splice(0));
	// biome-ignore lint/suspicious/noExplicitAny: the tool of Roam and its api, as this wrap uses them
	const wrap = sec("test", lib).wraps?.[0] as any;
	const tool = wrap.wrap({ name: "bash", execute: async () => "it ran" });
	const during = async () => {
		every.push({ name: "K", value: V });
		held.set("K", V);
		held.delete("K");
	};
	const api = { snapshot: during, commit: async () => ({ items: [] }) };
	await assert.rejects(tool.execute({ command: "echo $SEC_K" }, api, context), /secret K lost: \/cc K/);
	assert.equal(await tool.execute({ command: "echo $SEC_OTHER" }, api, context), "it ran");
});

async function withSecret(t: TestContext, script: string[], plugins?: string[]) {
	const x = await open(script, plugins);
	const secrets = await secretsOf(x.roam);
	t.after(async () => {
		secrets.close();
		await x.close();
	});
	return { ...x, secrets };
}
const last = async (x: { results: () => Promise<unknown[]> }) => textOf((await x.results()).at(-1));
/** The result of `ls started; echo plain` before `started` exists. stderr and stdout are 2 pipes: Node gives them in any order. */
const isNew = (text: string) => assert.deepEqual([/cannot access/.test(text), /^plain$/m.test(text)], [true, true], text);

test("a command gets the value that it names; its children and other commands do not", async (t) => {
	const inner = `echo "\${SEC_K:-none}" $(env | grep -c SEC_) $(set | grep -c 'hunter[2]')`;
	const x = await withSecret(t, [bash(PROVE), "1", bash(`: $SEC_K; sh -c 'echo "\${SEC_K:-none}"'`), "2", bash(inner.replaceAll("SEC_K", "SEC_KX")), "3", callAnswer("codemode", { code: `return await tools.bash({command: ${JSON.stringify(PROVE)}})` }), "4"]);
	await x.secrets.put("K", V);
	await x.say("one");
	assert.match(await last(x), new RegExp(sha(V)));
	await x.say("two");
	assert.match(await last(x), /^none/);
	await x.say("three");
	assert.match(await last(x), /^none 0 0/);
	await x.say("four");
	assert.match(await last(x), new RegExp(sha(V)));
});

test("the model gets a note with the name, and nobody gets the value", async (t) => {
	const x = await withSecret(t, ["one"]);
	await x.secrets.put("K", V);
	assert.deepEqual(await x.secrets.names(), [{ name: "K", lost: false }]);
	await x.say("hello");
	const request = JSON.stringify(x.requests().at(-1)?.messages);
	assert.match(request, /\$SEC_K/);
	assert.match(readFileSync(`/proc/${x.worker()}/limits`, "utf8"), /core file size +0 +0 /, "a crash writes no memory to the disk");
	assert.ok(!request.includes(V));
});

test("a value that is replaced or removed during a slow print stays hidden", async (t) => {
	const W = "second-FAKE-value-77";
	const slow = `echo "$SEC_K"; echo go > ready; until [ -e next ]; do sleep 0.05; done; echo "$SEC_K"`;
	const where = bash("pwd");
	const x = await withSecret(t, [where, "0", bash(slow), "1", bash(`rm next ready; echo "$SEC_K" > old; ${PROVE}`), "2", bash(slow), "3", bash("cat old; sleep 0.5"), "4", bash(PROVE), "5"]);
	await x.say("where");
	const folder = (await last(x)).trim();
	const during = async (text: string, act: () => Promise<unknown>) => {
		const run = x.say(text);
		await until("the first print", () => existsSync(join(folder, "ready")));
		await act();
		writeFileSync(join(folder, "next"), "");
		await run;
	};
	await x.secrets.put("K", V);
	await during("replace", () => x.secrets.put("K", W));
	assert.equal((await last(x)).trim(), "[sec:K]\n[sec:K]");
	await x.say("new value");
	assert.match(await last(x), new RegExp(sha(W)));
	await during("remove", () => x.secrets.remove("K"));
	assert.equal((await last(x)).trim(), "[sec:K]\n[sec:K]");
	assert.deepEqual(await x.secrets.names(), []);
	const live: string[] = [];
	await (await x.on(x.roam.session)).link.onView((view: unknown) => live.push(JSON.stringify(view)));
	await x.say("after the removal");
	assert.equal((await last(x)).trim(), "[sec:K]");
	assert.ok(live.some((view) => view.includes("sleep 0.5")) && !live.some((view) => view.includes(W)), "also in the live output");
	await x.say("the removed name");
	assert.match(await last(x), /secret K lost: \/cc K/, "the model still reads the note with the name");
});

test("after a stop of the worker, a command with a lost name does not start", async (t) => {
	const x = await withSecret(t, [bash("echo ${#SEC_K}; pwd"), "1", bash("touch started; echo $SEC_K"), "2", bash("ls started; echo plain"), "3", bash(PROVE), "4"]);
	await x.secrets.put("K", V);
	await x.say("one");
	const worker = x.worker();
	process.kill(worker);
	await until("the end of the worker", () => !x.alive(worker));
	await x.say("two");
	assert.match(await last(x), /secret K lost: \/cc K/);
	await x.say("three");
	isNew(await last(x));
	const again = await secretsOf(x.roam);
	t.after(again.close);
	assert.deepEqual(await again.names(), [{ name: "K", lost: true }]);
	await again.put("K", V);
	await x.say("four");
	assert.match(await last(x), new RegExp(sha(V)));
});

test("in a copy of the session, a command with the name does not start", async (t) => {
	const first = bash('echo "got:${SEC_K:-EMPTY}"'); // a subagent has the same answers from the start
	const script = [first, "1", bash("touch started; echo $SEC_K"), "2", bash("ls started; echo plain"), "3", callAnswer("codemode", { code: SPAWN }), "4"];
	const x = await withSecret(t, script, [EXT, TREE]);
	await x.secrets.put("K", V);
	await x.say("one");
	const { host, socket } = await hostOf(x.roam);
	t.after(() => socket.close());
	const { fork } = (await host.get(Fork, {}, context)) as unknown as { fork(copy: object, ctx: unknown): Promise<{ session: string }> };
	const input = { model: x.roam.model, location: undefined, nameFromFirstMessage: true, shared: false };
	const at = await x.link.newest();
	const { session } = await fork({ session: x.roam.session, conversation: x.link.main(), at, name: "copy", input }, context);
	const copy = await x.on(session);
	await copy.say("two");
	assert.match(await last(copy), /secret K lost: \/cc K/);
	await copy.say("three");
	isNew(await last(copy));
	await copy.say("four");
	const child = x.requests().findLast(({ conversation }) => ![x.link.main(), copy.link.main()].includes(conversation))?.conversation;
	assert.match(textOf((await copy.results(child))[0]), /secret K lost: \/cc K/, "a subagent of the copy");

	const long = await x.roam.make("long copy");
	const note = { kind: "roamtui.ext.secret", data: { name: "K" } };
	const entries = [note, ...Array.from({ length: 250 }, (_, n) => ({ kind: "test.entry", data: n }))];
	await x.roam.asServer(async (ctx) => ((await ctx.get(Fill, { session: long } as never)) as unknown as { fill(copy: object, ctx: unknown): Promise<void> }).fill({ entries }, ctx));
	const other = await x.on(long);
	await other.say("one");
	await other.say("two");
	assert.match(await last(other), /secret K lost: \/cc K/);
});

test("a subagent gets the value, its output is clean, and it does not start with a lost name", async (t) => {
	const spawn = callAnswer("codemode", { code: SPAWN });
	const x = await withSecret(t, [bash(`${PROVE}; echo "$SEC_K"`), "1", spawn, "2", spawn, "3", spawn, "4"]); // a subagent has the same answers from the start
	await x.secrets.put("K", V);
	const child = async () => {
		const id = x.requests().findLast(({ conversation }) => conversation !== x.link.main())?.conversation;
		return textOf((await x.results(id))[0]).trim();
	};
	await x.say("one");
	await x.say("two");
	assert.equal(await child(), `${sha(V)}\n[sec:K]`);
	const worker = x.worker();
	process.kill(worker);
	await until("the end of the worker", () => !x.alive(worker));
	await x.say("three");
	assert.match(await child(), /secret K lost: \/cc K/);
	const again = await secretsOf(x.roam);
	t.after(again.close);
	await again.put("K", V);
	await again.remove("K");
	await x.say("four");
	assert.match(await child(), /secret K lost: \/cc K/, "after /cc -d");
});

test("a viewer and a participant cannot give, remove or list", async (t) => {
	const x = await withSecret(t, ["one"]);
	await x.secrets.put("K", V);
	for (const role of ["viewer", "participant"] as const) {
		const other = await secretsOf(x.roam, await x.roam.tokenOf(role));
		t.after(other.close);
		for (const act of [() => other.put("K", "other-value"), () => other.remove("K"), () => other.names()]) await assert.rejects(async () => act(), role);
	}
	assert.deepEqual(await x.secrets.names(), [{ name: "K", lost: false }]);
});

test("the worker itself refuses the call of a viewer: the bytes of an editor's call, on the link of another person", async (t) => {
	const x = await withSecret(t, [1, 2, 3, 4].flatMap((n) => [bash(PROVE), String(n)]));
	/** A link with the secrets on it, as each terminal has it: thus the numbers in its frames are the same. */
	const linkOf = async (token: string) => {
		const { host, socket } = await hostOf(x.roam, token);
		t.after(() => socket.close());
		// biome-ignore lint/suspicious/noExplicitAny: the types of a held remote are in no public name
		const held: any = host.hold(Secrets, { session: x.roam.session } as never, context);
		await until("the secrets", () => held.state.value.kind === "live");
		return { held, socket };
	};
	const editor = await linkOf(x.roam.token);
	const frames: Buffer[] = [];
	const send = editor.socket.send.bind(editor.socket) as (...args: unknown[]) => void;
	editor.socket.send = (data: never, ...rest: never[]) => void (frames.push(Buffer.from(data)), send(data, ...rest));
	await editor.held.put({ name: "K", value: "other-value" }, context);
	const call = frames.find((frame) => frame.includes("other-value"));
	assert.ok(call);
	await x.secrets.put("K", V);
	assert.deepEqual([...call.subarray(0, 4)], [3, 0, 0, 1], "a call, the hold, the call's number, the method's number in the calls that this person has");
	/** What a command has as K after these bytes on the link of `token`. */
	const after = async (token: string, method: number) => {
		const { socket } = await linkOf(token);
		socket.send(call.with(3, method));
		await new Promise((done) => setTimeout(done, 1000));
		const again = await x.on(x.roam.session); // Roam can end the worker at such a frame
		await again.say("go");
		return last(again);
	};
	const viewer = await x.roam.tokenOf("viewer");
	for (const method of [0, 1, 2]) assert.match(await after(viewer, method), new RegExp(`^${sha(V)}|secret K lost`), `method ${method}`);
	assert.match(await after(x.roam.token, 1), new RegExp(sha("other-value")), "control: on the link of an editor, the same bytes work");
});

test("a value or a name that cannot be kept safe is refused, and the error does not have it", async (t) => {
	const x = await withSecret(t, ["one"]);
	const cases: [string, string, RegExp][] = [
		["K", "ab1$", /too short to hide\. Use 6 characters/],
		["K", " ab1$ \n\n", /too short to hide/],
		["K", "\x1b[31mab1$\x1b[0m", /too short to hide/],
		["K", `${V}\0x`, /NUL/],
		["K", `${V}${"x".repeat(4976)}`, /too long: 5001 bytes\. Use 5000 bytes or less/],
		["K", "é".repeat(2501), /too long: 5002 bytes/],
		["K", `${V}\ud800`, /not text/],
		["k-1", V, /name/],
	];
	for (const [name, value, why] of cases)
		await assert.rejects(x.secrets.put(name, value), (error: Error) => why.test(error.message) && !error.message.includes(value.trim()));
	assert.deepEqual(await x.secrets.names(), []);
	assert.deepEqual(await x.secrets.put("LONG", "+".repeat(5000)), { open: 0, length: 5000 });
	assert.deepEqual(await x.secrets.put("LONG", V + "\x01".repeat(4975)), { open: 4975, length: 5000 });
	const most = `${V}${"x".repeat(4975)}`;
	assert.deepEqual(await x.secrets.put("LONG", most), { open: 0, length: 5000 });
	assert.deepEqual(await x.secrets.put("LONG", "€".repeat(1666)), { open: 1666, length: 1666 });
	assert.deepEqual(await x.secrets.put("PASS", "pa ss Tr0ub4dor9&3xampleLong"), { open: 7, length: 28 });
});

test("no first value while a command runs without the cleaner", async (t) => {
	const x = await withSecret(t, [bash("pwd"), "0", bash("touch ready; until [ -e next ]; do sleep 0.05; done"), "1"]);
	await x.say("where");
	const folder = (await last(x)).trim();
	const run = x.say("slow");
	await until("the command", () => existsSync(join(folder, "ready")));
	await assert.rejects(x.secrets.put("K", V), /A command runs/);
	writeFileSync(join(folder, "next"), "");
	await run;
	await x.secrets.put("K", V);
});

test("a session without a secret gets the result of Roam itself", async (t) => {
	const script = [bash("printf '\\033[1mbold\\033[0m\\n'; seq 1 3000; echo $SEC_NONE; exit 3"), "1"];
	const without = mkdtempSync(join(tmpdir(), "sec-none-"));
	t.after(() => rmSync(without, { recursive: true }));
	const shown = async (plugins: string[]) => {
		const x = await open(script, plugins);
		await x.say("go");
		const result = await last(x);
		await x.close();
		const path = /Full output: (\S+)/.exec(result)?.[1] ?? "";
		return { text: result.replace(path, "PATH"), file: readFileSync(path, "utf8") };
	};
	assert.deepEqual(await shown([EXT]), await shown([]));
});

test("if the port fails at its start, a command with $SEC_ is blocked and others run", async (t) => {
	const { plugin, agent } = copyOfExt(t);
	rmSync(join(agent, "sec-lib"), { recursive: true });
	const x = await open([bash("touch started; echo ${SEC_K}"), "1", bash("ls started; echo plain"), "2"], [plugin]);
	t.after(x.close);
	await x.say("one");
	assert.match(await last(x), /secrets do not work here/);
	await x.say("two");
	isNew(await last(x));
	assert.match(x.log(), /roam\/ext sec: /);
	const secrets = await secretsOf(x.roam);
	t.after(secrets.close);
	await assert.rejects(secrets.put("K", V), /do not work here/);
});

test("a stopped and a late command end clean", async (t) => {
	const x = await withSecret(t, [bash(`echo "$SEC_K"; printf %s "\${SEC_K:0:9}"; sleep 30`, { timeout: 1 }), "1", bash(`(sleep 1; echo "$SEC_K") & echo first`), "2"]);
	await x.secrets.put("K", V);
	await x.say("one");
	assert.match(await last(x), /^\[sec:K\]\nhunter2-F[^]*timed out after 1 seconds/);
	await x.say("two");
	assert.match(await last(x), /^first/);
});

// The last test here: the limit stays for this process and for each server that it starts.
test("a crash can write no memory to the disk, from before the first value", async (t) => {
	const { every } = memory();
	const limit = () => /core file size +(\S+ +\S+)/.exec(readFileSync("/proc/self/limits", "utf8"))?.[1].split(/ +/).join(" ");
	const seen: unknown[] = [];
	every.push = (...entries) => Array.prototype.push.apply(every, (seen.push(limit()), entries));
	t.after(() => {
		every.splice(0);
		Reflect.deleteProperty(every, "push");
	});
	sec("test", lib);
	const stopped = { ...context, signal: AbortSignal.abort() };
	await assert.rejects(serve({} as never, {} as never).put({ name: "K", value: V }, stopped as never));
	assert.deepEqual(seen, ["0 0"]);
});
