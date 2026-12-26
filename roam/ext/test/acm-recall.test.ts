// acm_recall: finds old text of this branch by key words, and reads 1 entry of it.
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { TREE } from "../../tui/test/fixture.ts";
import * as search from "../../../pi/.pi/agent/acm-lib/session-search.ts";
import { recall } from "../src/acm-recall.ts";
import { copyOfExt, EXT, open, textOf, until } from "./open.ts";
import { secretsOf } from "./secrets.ts";

const HOUR = 3_600_000;
const VALUE = "hunter2-FAKE-9f8e7d6c5b4a";

type Args = { query?: string; id?: number; pattern?: string; offset?: number; limit?: number };
type Part = { type: string; [key: string]: unknown };
const text = (text: string): Part => ({ type: "text", text });
const call = (name: string, args: object, id = "c1"): Part => ({ type: "toolCall", id, name, arguments: args });
const entry = (id: number, role: string, content: string | Part[], more: object = {}, kind = role === "user" ? "pi.harness.input" : `pi.${role}`) =>
	({ id, kind, model: [{ role, content, timestamp: Date.now() - HOUR, ...more }] });
const result = (id: number, toolName: string, content: string, toolCallId = "c1", more: object = {}) => entry(id, "toolResult", [text(content)], { toolName, toolCallId, ...more });

/** The answer of the tool for a branch with these entries, 2 on each page. */
async function ask(entries: { id: number }[], args: Args, clean = (text: string) => text) {
	const { execute } = recall(clean, search) as unknown as { execute: (...args: object[]) => Promise<{ output: Part[]; isError?: boolean }> };
	const scanEntries = async ({ minEntryId = 0, maxEntryId = Infinity, order }: { minEntryId?: number; maxEntryId?: number; order?: string }, _limit: number, from = 0) => {
		const found = entries.filter(({ id }) => id >= minEntryId && id <= maxEntryId);
		if (order !== "ascending") found.reverse();
		return { items: found.slice(from, from + 2), next: from + 2 < found.length ? from + 2 : undefined };
	};
	return textOf({ content: (await execute(args, { conversationId: 1, commit: (work: (tx: object) => unknown) => work({ scanEntries }) }, {})).output });
}

test("acm_recall: the order is the order of scoreHit, and the answer has the form of the spec", async () => {
	const day = 24 * HOUR;
	const entries = [
		entry(3, "user", [text('<sender kind="person" person="1" name="Zebra"/>'), text("Where is the zebra?")], { timestamp: Date.now() - 3 * day }),
		entry(4, "assistant", [{ type: "thinking", thinking: "zebra zebra" }, text("I look."), call("bash", { command: "make zebra" })], { timestamp: Date.now() - 2 * HOUR }),
		result(5, "bash", "one\na zebra\nthree", "c1", { timestamp: Date.now() - 2 * HOUR }),
		entry(6, "assistant", [text("No animal here."), call("read", { path: "a.md" })]),
		// A provider can use the id of a call again.
		result(7, "read", "ZEBRA here\n\nand a zebra there"),
	];
	const now = Date.now();
	const scores = [[3, "Where is the zebra?", "user", ""], [4, 'I look.\ncall bash {"command":"make zebra"}', "assistant", ""], [5, "one\na zebra\nthree", "toolResult", "bash"], [7, "ZEBRA here\n\nand a zebra there", "toolResult", "read"]] as const;
	const times = new Map(entries.map(({ id, model }) => [id, model[0].timestamp]));
	const order = scores.map(([id, text, role, tool]) => ({ id, score: search.scoreHit("zebra", text, role, tool, times.get(id) ?? 0, now) })).sort((a, b) => b.score - a.score);
	// The number is the place of the text, for a call with `offset`.
	const rows: Record<number, string> = {
		3: "user | 3 d ago\n   0: Where is the zebra?",
		4: 'assistant | 2 h ago\n   8: call bash {"command":"make zebra"}',
		5: 'bash {"command":"make zebra"} | 2 h ago\n   4: a zebra',
		7: 'read {"path":"a.md"} | 1 h ago\n   0: ZEBRA here\n   12: and a zebra there',
	};
	const shown = order.map(({ id }, at) => `#${at + 1} this session | id ${id} | ${rows[id]}`);
	assert.equal(await ask(entries, { query: " Zebra " }), ["[acm recall] 4 matches in 1 session, top 4:", ...shown, `Read: acm_recall({"id":${order[0].id}})`].join("\n"));
	assert.notDeepEqual(order.map(({ id }) => id), order.map(({ id }) => id).sort(), "the order of the ids would also pass");
});

test("acm_recall: at most 8900 characters, 5 entries and 3 places of each; the last line is the read line", async () => {
	const long = `${"x".repeat(1200)} needle ${"y".repeat(300)}\n`.repeat(40);
	const entries = Array.from({ length: 30 }, (_, at) => [entry(2 * at + 1, "assistant", [call("bash", { command: "z".repeat(5000) }, `c${at}`)]), result(2 * at + 2, "bash", long, `c${at}`)]).flat();
	for (const query of ["needle", `needle ${"x".repeat(1100)}`]) {
		const answer = await ask(entries, { query });
		assert.ok(answer.length <= 8900, `${answer.length}`);
		assert.match(answer, /^\[acm recall\] 30 matches in 1 session, top 5:\n/);
		assert.match(answer, /\nRead: acm_recall\(\{"id":\d+\}\)$/);
	}
	const lines = (await ask(entries, { query: "needle" })).split("\n");
	assert.equal(lines.filter((line) => line.startsWith("#")).length, 5);
	assert.equal(lines.filter((line) => line.startsWith("   ")).length, 15);
});

test("acm_recall: what it does not search, and no match", async () => {
	const entries = [
		entry(1, "system", "zebra"),
		entry(2, "assistant", [{ type: "thinking", thinking: "zebra" }, call("acm_recall", { query: "zebra" })]),
		result(3, "acm_recall", "zebra"),
		result(4, "acm_read", "zebra"),
		entry(5, "user", "zebra", {}, "roamtui.ext.acm.ask"),
		{ id: 6, kind: "roamtui.ext.acm.pin", data: { text: "zebra" } },
		entry(7, "user", [text('<sender kind="person" name="zebra"/>'), text("a (b")]),
	];
	assert.equal(await ask(entries, { query: "zebra" }), "[acm recall] No match in the 7 entries of this session. Try other words.");
	assert.match(await ask(entries, { query: "(b" }), /^\[acm recall\] 1 match in 1 session, top 1:\n#1 this session \| id 7 \| user \| 1 h ago\n {3}0: a \(b\nRead: /);
	assert.match(await ask(entries, { query: "  " }), /^\[acm recall\] No match in the 7 entries/);
	assert.match(await ask(entries, {}), /query.*id/);
	// A summary is not the text of the person, and it stays: a copy of a session has no other source.
	const summary = entry(8, "user", [text("<summary>zebra</summary>")], {}, "pi.compaction");
	assert.match(await ask([...entries, summary], { query: "zebra" }), /\n#1 this session \| id 8 \| compaction \| 1 h ago\n/);
});

test("acm_recall: a hidden value is out before a cut, and each cut is between 2 characters", async () => {
	const clean = (text: string) => text.replaceAll(VALUE, "[sec:K]");
	const entries = [
		entry(1, "assistant", [call("bash", { command: `${"a".repeat(170)} ${VALUE}` })]),
		// 200 characters before the word is inside the value.
		result(2, "bash", `${VALUE}${"b".repeat(190)} word`),
		result(3, "bash", `${"\u{1f600}".repeat(200)}x word \u{1f600}${"\u{1f600}".repeat(200)}`),
	];
	for (const args of [{ query: "word" }, { query: "aaaa" }, { id: 2, offset: 0, limit: 12 }, { id: 2, pattern: "word" }, { id: 1, limit: 205 }]) {
		const answer = await ask(entries, args, clean);
		for (let at = 0; at + 6 <= VALUE.length; at++) assert.ok(!answer.includes(VALUE.slice(at, at + 6)), answer);
		assert.ok(answer.isWellFormed() && answer.includes("[sec:K]"), answer);
	}
});

test("acm_recall: `id` reads each entry with a message", async () => {
	const entries = [entry(1, "user", "a question"), entry(2, "assistant", [text("an answer"), call("acm_pin", { ids: [1] })]), { id: 3, kind: "test.data", data: {} }];
	assert.equal(await ask(entries, { id: 1 }), "[characters 0 to 10 of 10]\na question");
	assert.equal(await ask(entries, { id: 2, pattern: "acm_pin" }), '10: call acm_pin {"ids":[1]}');
	for (const id of [3, 4]) assert.equal(await ask(entries, { id }), `This branch has no entry ${id} with a message.`);
});

test("acm_recall: a range, plain text, and an id that is no entry", async () => {
	const line = (n: number) => `line ${n} ${"x".repeat(90)}`;
	const text = `${Array.from({ length: 200 }, (_, at) => `${line(at + 1)}\n`).join("")}END a.c (1|2) a.c (1|2)\n`;
	const read = (args: Args) => ask([result(7, "bash", text)], { id: 7, ...args });
	const start = await read({});
	assert.ok(start.length <= 9000 && start.length > 8500);
	assert.ok(start.startsWith(`[characters 0 to 8900 of ${text.length}]\n${line(1)}`), start);
	assert.equal(await read({ offset: 1000, limit: 50 }), `[characters 1000 to 1050 of ${text.length}]\n${text.slice(1000, 1050)}`);
	assert.ok((await read({ offset: 19000 })).endsWith(text.slice(-300)));
	assert.match(await read({ offset: 99999 }), /^\[characters \d+ to \d+ of \d+\]\n$/);
	assert.equal(await read({ pattern: "a.c (1|2)" }), `${text.indexOf("END a.c")}: END a.c (1|2) a.c (1|2)`, "1 time for the 2 places on the line");
	// 7 and 70 to 79; each one starts with its place, for a call with `offset`.
	const seven = await read({ pattern: "line 7" });
	assert.ok(seven.startsWith(`${text.indexOf("line 7 ")}: ${line(7)}\n${text.indexOf("line 70 ")}: line 70 `), seven);
	assert.match(await read({ pattern: "nothing" }), /^No "nothing" in the \d+ characters/);
	assert.match(await read({ pattern: "END A" }), /^No "END A"/, "the large and small letters count here");
	const many = await read({ pattern: "line" });
	assert.ok(many.length <= 9000);
	assert.match(many, /\n\[more: use a longer text\]$/);
	assert.match(await read({ id: 9999 }), /no entry 9999/);
});

test("acm_recall: all parts of an entry together are the original", async () => {
	for (const text of ["", "a"].map((start) => start + "\u{1f600}x\u{1f680}ab".repeat(3000))) {
		const read = (args: Args) => ask([result(7, "read", text)], { id: 7, ...args });
		for (const limit of [undefined, 1001, 1002]) {
			let all = "";
			while (all.length < text.length) {
				const [, from, to, part] = (await read({ offset: all.length, limit })).match(/^\[characters (\d+) to (\d+) of \d+\]\n([^]*)$/) ?? assert.fail("no part");
				assert.deepEqual([Number(from), part], [all.length, text.slice(all.length, Number(to))]);
				assert.ok(part.isWellFormed() && part.length > 0);
				all += part;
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
	const { limit } = (recall((text) => text, search).parameters as unknown as { properties: { limit: { minimum: number } } }).properties;
	assert.equal(limit.minimum, 2, "1 could give an empty part for ever");
});

/** The ports with `acm_recall`, and a tool that writes 5000 old entries. */
function withRecall(t: TestContext) {
	const copy = copyOfExt(t);
	cpSync(join(EXT, "../../pi/.pi/agent/acm-lib"), join(copy.agent, "acm-lib"), { recursive: true });
	const file = join(copy.plugin, "worker.ts");
	const fill = `{ name: "fill", description: "fill", direct: true, parameters: { type: "object", properties: {} }, execute: async (_args, api, context) => {
		// The cut starts the script of the faux model again.
		if (globalThis.filled) return { output: [] };
		globalThis.filled = true;
		const old = (at) => ({ kind: "test.old", model: [{ role: "user", timestamp: Date.now(), content: "old" + at + " " + "lorem ipsum ".repeat(170) }] });
		for (let page = 0; page < 10; page++) await api.commit(async (tx) => { for (let at = 0; at < 500; at++) await tx.appendEntry(api.conversationId, old(page * 500 + at)); }, context);
		await api.commit((tx) => tx.appendEntry(api.conversationId, { kind: "test.cut", head: "self", model: [{ role: "user", timestamp: Date.now(), content: "cut" }] }), context);
		return { output: [{ type: "text", text: "filled" }] };
	} }`;
	const [from, to] = [/^\t+acm: .*$/m, `$&\n"acm-recall": (name) => ({ name, tools: [recall(withoutSecrets), defineTool(${fill} as never)] }) as never,`];
	const code = readFileSync(file, "utf8").replace(from, to);
	writeFileSync(file, `import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";\nimport { recall } from "./src/acm-recall.ts";\n${code}`);
	return copy.plugin;
}
const answers = async (x: Pick<Awaited<ReturnType<typeof open>>, "results">) => (await x.results()).filter(({ toolName }) => toolName === "acm_recall").map(textOf);

test("acm_recall: text before a compaction, not its own answers, and no shell", async (t) => {
	const file = join(tmpdir(), `acm-recall-${process.pid}`);
	const queries = ["zebra", `$(touch ${file})`, `\`touch ${file}\``];
	// The script goes on after the first answer again when the compaction is done: the word comes 1 time.
	const command = `mkdir ${file}.once && echo ze''bra`;
	const x = await open([
		"hello",
		callAnswer("bash", { command }),
		callsAnswer(queries.map((query) => ({ tool: "acm_recall", args: { query } }))),
		callAnswer("acm_recall", { query: "zebra" }),
		"done",
	], [withRecall(t)]);
	try {
		await x.say("first");
		await x.say("second");
		const [bash] = await x.results();
		await x.say("long ".repeat(20_000));
		await x.link.compact();
		await until("the compaction", async () => (await x.history()).some(({ kind }) => kind === "pi.compaction"));
		await x.say("go");
		assert.ok(!x.requests().at(-1)?.messages.some((message) => message.role === "toolResult" && textOf(message) === "zebra\n"));
		const found = `[acm recall] 1 match in 1 session, top 1:\n#1 this session | id ${bash.id} | bash ${JSON.stringify({ command })} | 0 min ago\n   0: zebra\nRead: acm_recall({"id":${bash.id}})`;
		const all = await answers(x);
		assert.deepEqual([all.length, all[0], all[3], all[4], all[7]], [8, found, found, found, found]);
		assert.match(all[1], /^\[acm recall\] No match in the \d+ entries/);
		assert.ok(!existsSync(file));
		assert.equal(x.log(), "");
	} finally {
		rmSync(`${file}.once`, { recursive: true, force: true });
		await x.close();
	}
});

test("acm_recall: not the text of a branch that the person left", async (t) => {
	const x = await open(["one", "two", callsAnswer(["zebra", "giraffe"].map((query) => ({ tool: "acm_recall", args: { query } }))), "three"], [withRecall(t), TREE]);
	try {
		await x.say("a zebra");
		const early = (await x.history()).at(-1).id;
		await x.say("a giraffe");
		await x.say("look");
		const before = await answers(x);
		assert.equal(before.length, 2);
		for (const answer of before) assert.match(answer, /^\[acm recall\] 1 match /);
		const main = x.link.main();
		const key = await x.link.tree.move({ from: main, at: early });
		await until("the move", () => x.link.main() === key);
		await x.say("on the new branch");
		await x.say("look again");
		const [zebra, giraffe] = await answers(x);
		assert.match(zebra, /^\[acm recall\] 1 match /);
		assert.match(giraffe, /^\[acm recall\] No match /);
	} finally {
		await x.close();
	}
});

test("acm_recall: a value that the model printed before /cc", async (t) => {
	// The script cannot know the id of the entry before the start, so it reads each one.
	const ids = Array.from({ length: 30 }, (_, at) => ({ tool: "acm_recall", args: { id: at + 1 } }));
	const x = await open([callAnswer("bash", { command: `echo ${VALUE} zebra` }), "one", callAnswer("acm_recall", { query: "zebra" }), callsAnswer(ids), "two"], [withRecall(t)]);
	const secrets = await secretsOf(x.roam);
	try {
		await x.say("first");
		assert.ok(JSON.stringify(await x.results()).includes(VALUE));
		await secrets.put("K", VALUE);
		await x.say("second");
		const [answer, ...entries] = await answers(x);
		assert.match(answer, /\| bash \{"command":"echo \[sec:K\] zebra"\} \|.*\n {3}0: \[sec:K\] zebra\n/);
		assert.ok(!answer.includes(VALUE));
		const [bash] = await x.results();
		assert.equal(entries.length, ids.length);
		assert.equal(entries[bash.id - 1], "[characters 0 to 14 of 14]\n[sec:K] zebra\n");
	} finally {
		secrets.close();
		await x.close();
	}
});

test("acm_recall: no script calls it, so its answer is never in the result of a script", async (t) => {
	// The word is not in the script itself.
	const code = `try { return "GOT " + await tools.acm_recall({ query: ["ze", "bra"].join("") }); } catch (error) { return "REFUSED " + error.message; }`;
	const x = await open([callAnswer("codemode", { code }), callAnswer("acm_recall", { query: "zebra" }), "done"], [withRecall(t)]);
	try {
		await x.say("a zebra");
		assert.ok(x.requests()[0].tools.some(({ name }) => name === "acm_recall"), "the model has it");
		const [script] = await x.results();
		assert.match(textOf(script), /REFUSED .*acm_recall/);
		const [answer] = await answers(x);
		assert.match(answer, /^\[acm recall\] 1 match in 1 session, top 1:\n#1 this session \| id \d+ \| user \| 0 min ago\n {3}0: a zebra\nRead: [^\n]*$/);
	} finally {
		await x.close();
	}
});

test("acm_recall: the time for 5000 entries", async (t) => {
	const x = await open([callAnswer("fill", {}), callAnswer("acm_recall", { query: "lorem" }), "end"], [withRecall(t)]);
	try {
		await (await x.branch()).submit("go", "followUp", "fill");
		const found = await until("the answer", async () => (await x.results()).find(({ toolName }) => toolName === "acm_recall"));
		t.diagnostic(`${found.durationMs} ms for 5000 entries of 2 KB`);
		assert.match(textOf(found), /^\[acm recall\] 5000 matches in 1 session, top 5:\n/);
	} finally {
		await x.close();
	}
});
