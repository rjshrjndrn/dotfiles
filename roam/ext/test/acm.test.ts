// acm: a request has only the start of a large old result; `acm_read` gives the rest. Nothing is stored.
import assert from "node:assert/strict";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { TREE } from "../../tui/test/fixture.ts";
import { acm } from "../src/acm.ts";
import { copyOfExt, EXT, open, SPAWN, textOf, until } from "./open.ts";

type Roam = Awaited<ReturnType<typeof open>>;
/** What a script returned: Roam puts a line before it. */
const returned = (result: Parameters<typeof textOf>[0]) => JSON.parse(textOf(result).match(/\[[^]*\]/)?.[0] ?? assert.fail(textOf(result)));
const DIGITS = "0123456789";
const long = (chars: number) => DIGITS.repeat(chars / 10 + 1).slice(0, chars);
const fetched = (args: Record<string, number | boolean>) => ({ tool: "web_fetch", args });
/** The ports without their `web_fetch`: the spy's one gives a result as a test needs it. */
function withoutFetch(t: TestContext) {
	const copy = copyOfExt(t);
	const file = join(copy.plugin, "worker.ts");
	writeFileSync(file, readFileSync(file, "utf8").replace(/^\t+"web-fetch":.*\n/m, ""));
	return copy;
}
const preview = (id: number, chars: number) =>
	`${long(1000)}\n[acm: the first 1000 of ${chars} characters. The rest: acm_read({"id":${id},"offset":1000}) or acm_read({"id":${id},"pattern":"plain text"})]`;
/** The tool results in the last request, by their call. */
const shown = (x: Roam) => {
	const { messages } = x.requests().at(-1) ?? assert.fail("no request");
	return new Map(messages.filter(({ role }) => role === "toolResult").map((result) => [result.toolCallId, result]));
};
/** A script of the model that asks for the start of each entry id, and then does `more`. */
const readAll = (more = "") => callAnswer("codemode", {
	code: `const found = [];
for (let id = 1; id < 150; id++) try { found.push([id, String(await tools.acm_read({ id, offset: 0, limit: 40 }))]); } catch {}
${more}
return JSON.stringify(found);`,
});
/** What the last such script of a branch got: only the results of this branch, with their own text. Gives the ids. */
async function readable(x: Pick<Roam, "results">, key?: string) {
	const results = await x.results(key);
	const script = results.filter(({ toolName }) => toolName === "codemode").at(-1);
	const before = results.filter(({ id }) => id < Math.min(script.id, 150));
	const texts = before.map((result) => [result.id, textOf(result).slice(0, 40)]);
	assert.deepEqual((returned(script) as [number, string][]).map(([id, text]) => [id, text.slice(text.indexOf("\n") + 1)]), texts);
	return before.map(({ id }) => id);
}
/** The entries of a conversation, in pages of 2, as a hook reads them. `read`: the ids that it gave. */
function store(entries: { id: number; kind?: string; model?: object[]; data?: object }[], tools = ["acm_read"]) {
	const read: number[] = [];
	return {
		read,
		conversationId: "one",
		agent: async () => ({ tools: tools.map((name) => ({ name })) }),
		entry: async (id: number) => entries.find((entry) => entry.id === id),
		entries: async ({ minEntryId = 1, order = "descending" }: { minEntryId?: number; order?: string }) => {
			assert.equal(order, "ascending");
			const found = entries.filter(({ id }) => id >= minEntryId);
			read.push(...found.slice(0, 2).map(({ id }) => id));
			return { items: found.slice(0, 2), ...(found.length > 2 && { next: {} }) };
		},
	};
}
/** A large result that is different in each call. */
const RANDOM = callAnswer("bash", { command: "echo $RANDOM$RANDOM$RANDOM; printf '0123456789%.0s' $(seq 2000)" });

test("acm: which results are cut, and equal input gives equal bytes", async (t) => {
	const x = await open([
		callsAnswer([
			...[fetched({ chars: 9999 }), fetched({ chars: 10000 }), fetched({ chars: 12000, image: true }), fetched({ chars: 12000, parts: 2 })],
			{ tool: "bash", args: { command: "printf '0123456789%.0s' $(seq 1500)" } },
			{ tool: "bash", args: { command: "printf '0123456789%.0s' $(seq 1500); exit 3" } },
			{ tool: "codemode", args: { code: `return "0123456789".repeat(1500)` } },
		]),
		"one",
		"two",
	], [withoutFetch(t).plugin]);
	try {
		await x.say("start");
		const stored = await x.results();
		const sent = shown(x);
		assert.deepEqual([...sent.keys()].sort(), stored.map(({ toolCallId }) => toolCallId).sort(), "each call keeps its result");
		const text = ({ toolCallId }: { toolCallId: string }) => textOf(sent.get(toolCallId));
		// A client gets a place instead of the bytes of an image.
		const form = ({ content }: Parameters<typeof textOf>[0]) => content.map((part: { type: string; text?: string }) => part.text ?? part.type);
		const whole = (result: Parameters<typeof textOf>[0]) => assert.deepEqual(form(sent.get(result.toolCallId)), form(result));
		const [short, cut, picture, parts] = [9999, 10000, 12000, 24000].map((chars) =>
			stored.find((result) => result.toolName === "web_fetch" && textOf(result).length === chars && (chars !== 12000 || result.content.length === 2)),
		);
		for (const result of [short, picture, parts, stored.find(({ toolName }) => toolName === "codemode")]) whole(result);
		assert.equal(text(cut), preview(cut.id, 10000));
		const [good, bad] = [false, true].map((isError) => stored.find((result) => result.toolName === "bash" && result.isError === isError));
		assert.equal(text(good), preview(good.id, textOf(good).length));
		assert.equal(sent.get(bad.toolCallId).isError, true);
		assert.ok(textOf(bad).length > 10000, "the store has the whole result");
		assert.ok(text(bad).length < 1500);

		await x.say("more");
		const [first, second] = x.requests().slice(-2).map(({ messages }) => messages.map((message) => JSON.stringify(message)));
		assert.deepEqual(second.slice(0, first.length), first);
		const worker = x.worker();
		process.kill(worker);
		await until("the end of the worker", () => !x.alive(worker));
		await x.say("after a stop of the worker");
		const third = x.requests().at(-1)?.messages.map((message) => JSON.stringify(message));
		assert.deepEqual(third?.slice(0, second.length), second);
		assert.equal(x.log(), "");
	} finally {
		await x.close();
	}
});

test("acm_read: a range, plain text, and an id that is no result", async () => {
	const line = (n: number) => `line ${n} ${"x".repeat(90)}`;
	const command = `for n in $(seq 200); do echo "line $n ${"x".repeat(90)}"; done; echo "END a.c (1|2) a.c (1|2)"`;
	const read = (more: object) => `try { out.push(String(await tools.acm_read({ id, ...${JSON.stringify(more)} }))); } catch (error) { out.push("ERROR " + error.message); }`;
	const script = `let id = 1; for (; id < 30; id++) { try { await tools.acm_read({ id }); break; } catch {} }
const out = [];
${[{}, { offset: 1000, limit: 50 }, { offset: 19000 }, { offset: 99999 }, { pattern: "a.c (1|2)" }, { pattern: "line 7" }, { pattern: "nothing" }, { pattern: "line" }].map(read).join("\n")}
id = 1; ${read({})}
id = 9999; ${read({})}
return JSON.stringify(out.map((text) => [text.length, text.slice(0, 400), text.slice(-400)]));`;
	const x = await open([callAnswer("bash", { command }), callAnswer("codemode", { code: script }), "done"]);
	try {
		await x.say("start");
		const [bash, codemode] = await x.results();
		const text = textOf(bash);
		assert.ok(text.startsWith(line(1)));
		const [start, range, end, past, plain, seven, none, many, input, unknown] = returned(codemode) as [number, string, string][];
		assert.ok(start[0] <= 9000 && start[0] > 8500);
		assert.ok(start[1].startsWith(`[characters 0 to 8900 of ${text.length}]\n${line(1)}`), start[1]);
		assert.equal(range[1], `[characters 1000 to 1050 of ${text.length}]\n${text.slice(1000, 1050)}`);
		assert.ok(end[2].endsWith(text.slice(-300)));
		assert.match(past[1], /^\[characters \d+ to \d+ of \d+\]\n$/);
		const at = text.indexOf("END a.c");
		assert.equal(plain[1], `${at}: END a.c (1|2) a.c (1|2)`, "1 time for the 2 places on the line");
		// 7 and 70 to 79; each one starts with its place, for a call with `offset`.
		assert.ok(seven[1].startsWith(`${text.indexOf("line 7 ")}: ${line(7)}\n${text.indexOf("line 70 ")}: line 70 `), seven[1]);
		assert.match(none[1], /^No "nothing" in the \d+ characters/);
		assert.ok(many[0] <= 9000);
		assert.match(many[2], /\n\[more: use a longer text\]$/);
		for (const wrong of [input, unknown]) assert.match(wrong[1], /^ERROR .*no tool result/);
	} finally {
		await x.close();
	}
});

test("acm: on a branch that the person moves to, and in a subagent", async () => {
	// The model's answers go by their number in the conversation. A subagent uses the same script from its start.
	const x = await open([RANDOM, "one", RANDOM, "two", readAll(), "three"], [EXT, TREE]);
	try {
		await x.say("first");
		const early = (await x.history()).at(-1).id;
		await x.say("second");
		await x.say("third");
		const [a, b] = await readable(x);
		const main = x.link.main();
		const key = await x.link.tree.move({ from: main, at: early });
		await until("the move", () => x.link.main() === key);
		await x.say("on the new branch");
		await x.say("read on the new branch");
		const [same, other] = await readable(x);
		assert.equal(same, a);
		assert.notEqual(other, b);
	} finally {
		await x.close();
	}
	const y = await open([RANDOM, readAll(`try { ${SPAWN.replace("return", "")}; } catch {} // a subagent starts no other one`), "done"]);
	try {
		await y.say("start");
		const child = y.requests().find(({ conversation }) => conversation !== y.link.main())?.conversation;
		assert.equal((await readable(y)).length, 1);
		const [bash, script] = await y.results(child);
		assert.deepEqual(returned(script), [], "nothing of the main conversation");
		const sent = y.requests().find(({ conversation, messages }) => conversation === child && messages.some(({ role }) => role === "toolResult"));
		assert.ok(textOf(sent?.messages.at(-1)).includes(`acm_read({"id":${bash.id},`));
	} finally {
		await y.close();
	}
});

test("acm: after a compaction, in a copy, and in another session", async () => {
	const x = await open(["hello", RANDOM, readAll(), "ok"], [EXT, TREE]);
	try {
		await x.say("one");
		await x.say("two");
		const [a] = await readable(x);
		const at = (await x.history()).at(-1).id;
		await until("the copy", () => x.link.hasFork());
		const copy = await x.on((await x.link.fork({ from: x.link.main(), at }, x.roam.model)).id);
		await copy.say("in the copy");
		// The entries of a copy have new ids, and the line has the new one.
		const [bash] = await copy.results();
		assert.ok(textOf(shown(x).get(bash.toolCallId)).includes(`acm_read({"id":${bash.id},`));

		await x.say("long ".repeat(20_000));
		await x.link.compact();
		await until("the compaction", async () => (await x.history()).some(({ kind }) => kind === "pi.compaction"));
		await x.say("three");
		const after = x.requests().at(-3)?.messages;
		assert.ok(after?.some((message) => textOf(message).includes("<summary>")) && !after.some(({ role }) => role === "toolResult"));
		assert.equal((await readable(x))[0], a);

		const other = await x.on(await x.roam.make("Other"));
		await other.say("one");
		await other.say("two");
		assert.equal((await readable(other)).length, 1);
	} finally {
		await x.close();
	}
});

test("acm: the user's limits; a file with a fault leaves the results whole", async (t) => {
	const script = [callsAnswer([fetched({ chars: 600 })]), "done"];
	const { plugin, agent } = withoutFetch(t);
	const file = join(agent, "extensions/acm.json");
	for (const [text, form, log] of [
		['{"cacheTools":["web_fetch"],"cacheMinChars":600,"previewChars":10}', /^0123456789\n\[acm: the first 10 of 600/, /^$/],
		['{"cacheTools":"web_fetch","cacheMinChars":600,"previewChars":10}', /^\d{600}$/, /^roam\/ext acm: acm\.json[^\n]*$/],
		[undefined, /^\d{600}$/, /^roam\/ext acm: Cannot find module[^\n]*$/],
	] as const) {
		if (text === undefined) renameSync(file, `${file}.away`);
		else writeFileSync(file, text);
		const x = await open([...script], [plugin]);
		try {
			await x.say("start");
			assert.match(textOf([...shown(x).values()][0]), form);
			assert.match(x.log(), log);
			assert.equal(x.requests()[0].tools.some(({ name }) => name === "acm_read"), text === undefined ? false : text.includes("[\""));
		} finally {
			await x.close();
		}
	}
});

test("acm: the limits are whole numbers, and a cut result is shorter than its original", async (t) => {
	const limits = { cacheTools: ["read"], cacheMinChars: 10, previewChars: 9 };
	const wrong = [
		...[null, "", "4", true, 0.5, [3], -1, 10, undefined].map((previewChars) => ({ previewChars })),
		...[null, "10", true, 10.5, [10], undefined].map((cacheMinChars) => ({ cacheMinChars })),
		...[null, "read", undefined].map((cacheTools) => ({ cacheTools })),
	];
	for (const more of wrong) assert.throws(() => acm("test", { ...limits, ...more } as never), /^Error: acm\.json needs/, JSON.stringify(more));
	acm("test", { ...limits, previewChars: 0 });

	const sizes = Array.from({ length: 300 }, (_, more) => 10 + more);
	const messages = sizes.map((size) => ({ role: "toolResult", toolName: "read", toolCallId: `${size}`, timestamp: 1, content: [{ type: "text", text: long(size) }] }));
	const api = store(messages.map((message, id) => ({ id: 1000 + id, model: [message] })));
	const { beforeRequest } = acm("test", limits).hooks?.[0].handlers as unknown as { beforeRequest: (...args: object[]) => Promise<{ messages: object[] }> };
	const [note, ...rest] = (await beforeRequest({ messages }, api, {})).messages.map((message) => textOf(message as never));
	assert.match(note, /^<acm-context>/);
	const sent = rest.map((text) => text.length);
	for (const [at, size] of sizes.entries()) assert.ok(sent[at] <= size, `${size} became ${sent[at]}`);
	assert.ok((sent.at(-1) as number) < 200, "a large result is cut");
});

test("acm: a request stays whole if something is not as expected", async (t) => {
	const log = t.mock.method(console, "error", () => {});
	const { hooks } = acm("test", { cacheTools: ["read"], cacheMinChars: 10, previewChars: 4 });
	const { beforeRequest } = hooks?.[0].handlers as { beforeRequest: (request: object, api: object, context: object) => Promise<{ messages: object[] } | undefined> };
	const result = (toolCallId: string, ...texts: string[]) => ({
		...{ role: "toolResult", toolName: "read", toolCallId, timestamp: 1, content: texts.map((text) => ({ type: "text", text })) },
	});
	const harness = "<harness>\n[error] exit 3\n</harness>";
	const messages = [{ role: "user", content: "a text" }, result("a", `abc\u{1f600}${long(400)}`, harness), result("b", long(400), "more"), result("c", long(400), harness, "x"), { ...result("d", long(400)), toolName: "codemode" }];
	const history = [{ id: 7, model: [messages[1]] }, { id: 8, model: [result("z", "")] }, { id: 9, kind: "roamtui.ext.acm.pin", data: { add: [{ id: 6, at: 1 }] } }];
	const ask = async (list: object[], api: object) => (await beforeRequest({ messages: list }, api, {}))?.messages;

	assert.deepEqual(await ask(messages, store(history, [])), messages, "the model has no tool for the rest");
	const broken = { ...store(history), entries: async () => { throw new Error("no store"); } };
	for (const _ of [1, 2]) assert.equal(await ask(messages, broken), undefined);
	const wrong = [{ id: 10, kind: "roamtui.ext.acm.pin", data: { add: 5 } }];
	assert.equal(await ask(messages, store([...history, ...wrong])), undefined, "a fault in `fold`");
	assert.equal(await ask([messages[1], null as never], store(history)), undefined, "a fault in `view`");
	assert.equal(log.mock.callCount(), 3);

	const lost = result("lost", long(400));
	const api = store(history);
	const [note, user, cut, two, three, other, whole] = (await ask([...messages, lost], api)) as ReturnType<typeof result>[];
	assert.match(textOf(note), /^<acm-context>/);
	assert.deepEqual([user, two, three, other, whole], [messages[0], ...messages.slice(2), lost]);
	const rest = '[acm: the first 3 of 405 characters. The rest: acm_read({"id":7,"offset":3}) or acm_read({"id":7,"pattern":"plain text"})]';
	assert.deepEqual(cut, { ...messages[1], content: [{ type: "text", text: `abc\n${rest}` }, { type: "text", text: harness }] });
	history.push({ id: 10, model: [lost] });
	const [last] = ((await ask([lost], api)) as object[]).slice(-1);
	assert.match(textOf(last as never), /"id":10,/);
	assert.deepEqual(api.read, [7, 8, 9, 10], "an entry is read 1 time");

	// A provider can use the id of a call again, so the time of the result is a part of its key.
	const again = { ...messages[1], timestamp: 2 };
	const texts = (await ask([messages[1], again], { ...store([{ id: 7, model: [messages[1]] }, { id: 12, model: [again] }]), conversationId: "other" }))?.map((message) => textOf(message as never));
	assert.deepEqual(texts?.map((text) => text.match(/"id":(\d+)/)?.[1]), [undefined, "7", "12"]);
});

test("acm: each cut is between 2 characters, and all parts together are the original", async () => {
	for (const text of ["", "a"].map((start) => start + "\u{1f600}x\u{1f680}ab".repeat(3000)))
		for (const previewChars of [0, 1, 1000, 1001, 1002, 1003, 1004]) {
			const { tools, hooks } = acm("test", { cacheTools: ["read"], cacheMinChars: 10000, previewChars });
			const model = [{ role: "toolResult", toolName: "read", toolCallId: "a", timestamp: 1, content: [{ type: "text", text }] }];
			const api = store([{ id: 7, model }]);
			const { beforeRequest } = hooks?.[0].handlers as unknown as { beforeRequest: (...args: object[]) => Promise<{ messages: object[] }> };
			const [, start, first, at] = textOf((await beforeRequest({ messages: model }, api, {})).messages[1] as never).match(/^([^]*)\n\[acm: the first (\d+) of .*?"offset":(\d+)\}/) ?? assert.fail("no preview");
			assert.equal(first, at);

			const { execute } = tools?.[0] as unknown as { execute: (...args: object[]) => Promise<{ output: object[] }> };
			const read = async (args: object) => textOf({ content: (await execute({ id: 7, ...args }, { commit: async () => ({ items: [{ model }] }) }, {})).output });
			for (const limit of [undefined, 1001, 1002]) {
				let [all, offset] = [start, Number(at)];
				while (offset < text.length) {
					const [, from, to, part] = (await read({ offset, limit })).match(/^\[characters (\d+) to (\d+) of \d+\]\n([^]*)$/) ?? assert.fail("no part");
					assert.deepEqual([Number(from), part], [offset, text.slice(offset, Number(to))]);
					assert.ok(part.isWellFormed() && part.length > 0);
					[all, offset] = [all + part, Number(to)];
				}
				assert.equal(all, text);
			}
			const inside = text.indexOf("\u{1f680}") + 1;
			assert.match(await read({ offset: inside, limit: 2 }), new RegExp(`^\\[characters ${inside - 1} to ${inside + 1} of \\d+\\]\n\u{1f680}$`), "the smallest part");
			// 200 characters before `ab`, and 200 after it, are inside a character.
			const [, from, hit] = (await read({ pattern: "ab" })).split("\n")[1].match(/^(\d+): (.*)$/) ?? assert.fail("no place");
			assert.ok(hit.isWellFormed());
			assert.ok(text.startsWith(hit, Number(from)));
		}
	const limit = (acm("test", { cacheTools: [], cacheMinChars: 2, previewChars: 1 }).tools?.[0].parameters as { properties: { limit: { minimum: number } } }).properties.limit;
	assert.equal(limit.minimum, 2, "1 could give an empty part for ever");
});
