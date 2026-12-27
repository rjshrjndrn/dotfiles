// The 3 plugins (ext, tree, tla-gate) in 1 server, with a secret. What must always be true: each text of the person is in the
// right session or in the editor, and 1 time in total. No value is in the store, in a request or on a screen.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { attach } from "../../tui/src/link.mjs";
import { TREE } from "../../tui/test/fixture.ts";
import { open as openLive } from "../../tui/test/live.mjs";
import { fork, select } from "../../tui/test/terminal.mjs";
import { repo } from "../../tla-gate/test/kit.ts";
import { forward } from "./forward.ts";
import { copyOfExt, EXT, open, SPAWN, textOf, until } from "./open.ts";
import { PROVE, secretsOf, sha } from "./secrets.ts";

const [V, W] = ["hunter2-FAKE-9f8e7d6c5b4a", "sesame+OTHER/1a2b3c4d5e6f"];
const GATE = fileURLToPath(new URL("../../tla-gate/", import.meta.url));
const LSP_SERVER = fileURLToPath(new URL("./lsp-server.mjs", import.meta.url));
const ALL = [EXT, GATE, TREE];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const formsOf = (value: string) => [value, value.slice(0, 10), Buffer.from(value).toString("base64").slice(0, 20), Buffer.from(value).toString("hex"), encodeURIComponent(value)];
function isClean(where: string, text: string, values = [V, W]) {
	for (const form of values.flatMap(formsOf)) assert.ok(!text.includes(form), `a value is in ${where}`);
}
/** All files of the server and all requests. */
function storeIsClean(roam: { dataDir: string; requests: string }) {
	const root = dirname(roam.dataDir);
	const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
	assert.ok(files.length > 3, "the store has files");
	for (const { parentPath, name } of files) isClean(join(parentPath, name), readFileSync(join(parentPath, name), "latin1"));
	isClean("a request", readFileSync(roam.requests, "utf8"));
}

/** The gate, `lsp` and `sec` in 1 round of calls. The first conversation has it first, and so has a subagent. */
async function work(t: TestContext, more: string[] = []) {
	const { root, read } = repo(t);
	const { plugin, file } = copyOfExt(t);
	const settings = JSON.parse(readFileSync(file("pi/.pi/agent/settings.json"), "utf8"));
	Object.assign(settings.lsp.servers.typescript, { command: process.execPath, args: [LSP_SERVER, file("log")] });
	writeFileSync(file("pi/.pi/agent/settings.json"), JSON.stringify(settings));
	const i = "Work";
	const free = join(root, "free.ts");
	const prepare = callAnswer("bash", { i, command: `printf 'error: old %s' "$SEC_K" > ${free}` });
	const round = callsAnswer([
		{ tool: "edit", args: { i, path: join(root, "src/a.ts"), edits: [{ oldText: "old", newText: "new" }] } },
		{ tool: "edit", args: { i, path: free, edits: [{ oldText: "old", newText: "new" }] } },
	]);
	const print = callAnswer("bash", { i, command: `${PROVE}; echo "$SEC_K"; cat ${free}` });
	const x = await open([prepare, round, print, "one", ...more], [plugin, GATE, TREE]);
	const secrets = await secretsOf(x.roam);
	t.after(async () => {
		secrets.close();
		await x.close();
	});
	await secrets.put("K", V);
	/** What each conversation must have after the round. */
	const isRight = (results: { isError: boolean }[]) => {
		const texts = results.map(textOf);
		assert.deepEqual(results.map(({ isError }) => isError), [false, true, false, false], texts.join("\n---\n"));
		assert.match(texts[1], /Run tlc_check/);
		assert.doesNotMatch(texts[1], /\[lsp\]/);
		assert.equal(read("src/a.ts"), "old", "the gate stopped the edit");
		assert.match(texts[2], /\[lsp\] typescript: .*1 errors.*\n.*new \[sec:K\]/);
		assert.equal(texts[3].trim(), `${sha(V)}\n[sec:K]\nerror: new [sec:K]`);
		isClean("a result", JSON.stringify(results));
	};
	return { x, isRight };
}

test("together: a gate block, a good edit with lsp, and a secret in both", async (t) => {
	const { x, isRight } = await work(t);
	await x.say("start");
	isRight(await x.results());
	isClean("the history", JSON.stringify(await x.history()));
	storeIsClean(x.roam);
});

test("together: a subagent has the same gate, and its output is clean", async (t) => {
	const { x, isRight } = await work(t, [callAnswer("codemode", { code: SPAWN }), "two"]);
	await x.say("start");
	await x.say("spawn");
	const child = x.requests().findLast(({ conversation }) => conversation !== x.link.main())?.conversation;
	assert.ok(child);
	isRight(await x.results(child));
	isClean("the history of the subagent", JSON.stringify(await x.history(child)));
	storeIsClean(x.roam);
});

test("together: 2 sessions with other secrets at the same time", async (t) => {
	const command = `sleep 0.3; ${PROVE}; echo "$SEC_K"`;
	const x = await open([callAnswer("bash", { command }), "one", callAnswer("bash", { command }), "two"], ALL);
	const b = await x.roam.make("B");
	const y = await x.on(b);
	const [first, second] = [await secretsOf(x.roam), await secretsOf({ ...x.roam, session: b })];
	t.after(async () => {
		first.close();
		second.close();
		await x.close();
	});
	// The same name with 2 values, and 1 more name in each.
	await Promise.all([first.put("K", V), first.put("ONLYFIRST", `${V}-2`), second.put("K", W), second.put("ONLYSECOND", `${W}-2`)]);
	for (const text of ["go", "again"]) await Promise.all([x.say(`first ${text}`), y.say(`second ${text}`)]);
	for (const [own, value, name, other, text] of [[x, V, "ONLYSECOND", y, "first"], [y, W, "ONLYFIRST", x, "second"]] as const) {
		assert.deepEqual((await own.results()).map((result) => textOf(result).trim()), Array(2).fill(`${sha(value)}\n[sec:K]`));
		assert.ok(!JSON.stringify(await own.history()).includes(name), "the name of the other session");
		assert.ok(!JSON.stringify(await other.history()).includes(`${text} go`), "a text in the other session");
	}
	assert.deepEqual((await first.names()).map(({ name }) => name).sort(), ["K", "ONLYFIRST"]);
	assert.deepEqual((await second.names()).map(({ name }) => name).sort(), ["K", "ONLYSECOND"]);
	const requests = x.requests().map((request) => JSON.stringify(request));
	assert.ok(requests.length >= 8 && !requests.some((request) => request.includes("ONLYFIRST") && request.includes("ONLYSECOND")));
	storeIsClean(x.roam);
});

test("together: a pin, a slide, a recall and a note, with the gate and a secret", async (t) => {
	const { root, read } = repo(t);
	const note = "Magpies nest in the north tower";
	const x = await open(
		[
			"one",
			callAnswer("bash", { command: `echo "MARMALADE $SEC_K"` }),
			// Entry 11 is the first message of the person: the secret has an entry before it.
			callAnswer("acm_pin", { ids: [11], action: "pin" }),
			callAnswer("acm_slide", { keepMinutes: 0 }),
			callAnswer("acm_recall", { query: "MARMALADE" }),
			callAnswer("codemode", { code: `return String(await tools.acm_save_memory({ note: "${note}" }))` }),
			callAnswer("edit", { path: join(root, "src/a.ts"), edits: [{ oldText: "old", newText: "new" }] }),
			...Array(9).fill("the end"),
		],
		[...ALL, forward(t)],
	);
	const { machine } = await x.link.folder();
	const make = async (name: string) => x.on(await x.roam.make(name, { input: { model: x.roam.model, location: { kind: "folder", location: { machine, folder: root } } } }));
	const a = await make("A");
	const secrets = await secretsOf({ ...x.roam, session: a.link.session });
	t.after(async () => {
		secrets.close();
		await x.close();
	});
	await secrets.put("K", V);
	await a.say("KEEP this");
	await a.say("THE QUESTION");
	const results = Object.fromEntries((await a.results()).map((result) => [result.toolName, result]));
	const last = x.requests().at(-1)?.messages.map(textOf) ?? [];
	assert.equal(last.filter((text) => /^\[pinned:11 user\]\n[^]*KEEP this$/.test(text)).length, 1, "the pin");
	assert.equal(last.filter((text) => text.startsWith("[acm slide]")).length, 1, "the slide");
	assert.ok(!last.some((text) => text.startsWith("MARMALADE")), "the old result left");
	assert.match(textOf(results.acm_recall), /this session \| id \d+ \| bash [^]*MARMALADE \[sec:K\]/);
	assert.match(textOf(results.codemode), /\[acm\] Saved/);
	assert.match(textOf(results.edit), /Run tlc_check/);
	assert.equal(read("src/a.ts"), "old");
	const b = await make("B");
	await b.say("a new session");
	const first = x.requests().at(-1)?.messages.map(textOf) ?? [];
	assert.ok(first.some((text) => text.includes("a new session")) && first.some((text) => text.includes("<acm-context>") && text.includes(note)), "the note is in the first request of the next session");
	assert.equal(x.log(), "");
	isClean("the history", JSON.stringify(await a.history()));
	storeIsClean(x.roam);
});

// biome-ignore-start lint/suspicious/noExplicitAny: a test client that reads the terminal as plain data
/** A terminal with a secret and "first" -> a command with it -> ONE -> "second" -> TWO. */
async function terminal(t: TestContext, options = {}) {
	const s: any = await openLive(t, [callAnswer("bash", { command: 'echo "$SEC_K"' }), "ONE", "TWO", "THREE", "FOUR", "FIVE"], { plugins: ALL, ...options } as never);
	await until("the plugins", () => s.agent.hasTree);
	const secrets = await secretsOf(s.roam);
	await secrets.put("K", V);
	secrets.close();
	for (const text of ["first", "second"]) await s.session.prompt(text);
	const idOf = (words: string) => s.sessionManager.getEntries().find((entry: any) => JSON.stringify(entry.message?.content ?? "").includes(words)).id;
	const texts = ["first", "second"];
	return Object.assign(s, {
		idOf,
		go: () => select(s.session, idOf('"ONE"')),
		asked: () => until("the question", () => s.lists.some(({ title }: any) => title === "Summarize branch?")),
		/** The server stops and starts. In the cut, the person presses Enter on 1 text. */
		restart: async () => {
			s.proxy.refuse = true;
			const now = await s.roam.restart();
			Object.assign(s.roam, now);
			s.proxy.moved(now);
			s.proxy.cut();
			await s.lost();
			await Promise.race([Promise.resolve(s.enter("in the cut")).catch(() => {}), pause(500)]);
			texts.push("in the cut");
			s.proxy.refuse = false;
			await s.again();
		},
		/** The rules at the top of this file, for all branches, after 1 more message. */
		check: async (session = s.roam.session) => {
			const link: any = await attach({ ...s.roam, session } as any);
			let branches: { conversation: string }[] = [];
			link.tree.onBranches((all: typeof branches) => (branches = all));
			await until("the branches", () => branches.length > 0);
			/** The entries of all branches. A branch has those of its parent too. */
			const everywhere = async () => {
				const entries = new Map<number, any>();
				for (const { conversation } of branches) for (const entry of await link.branch(conversation).history()) entries.set(entry.id, entry);
				return [...entries.values()];
			};
			const words = (entries: any[]) => entries.flatMap(({ model }) => model ?? []).filter(({ role }) => role === "user").map(textOf);
			const inEditor = s.typed();
			const count = (all: string[], text: string) => all.filter((one) => one.includes(text)).length;
			const there = words(await everywhere());
			for (const text of texts) assert.equal(count(there, text) + (inEditor.includes(text) ? 1 : 0), 1, `${text}: ${JSON.stringify({ there, inEditor, notices: s.notices })}`);
			s.type("");
			await s.session.prompt("at the end");
			assert.equal(count(words(await everywhere()), "at the end"), 1);
			assert.equal(s.session.messages.at(-1).role, "assistant");
			link.close();
			isClean("the terminal", JSON.stringify([s.notices, s.events, s.lists, s.session.messages, inEditor]));
			assert.ok(JSON.stringify(s.events).includes("[sec:K]"), "the command had the value");
			storeIsClean(s.roam);
		},
	});
}

test("together: a restart of the server in a branch summary", async (t) => {
	const s = await terminal(t);
	s.user.choose = () => "Summarize";
	s.roam.summary({ ms: 3000, text: "LATE" });
	await s.go();
	await until("the call", () => s.roam.summaries().length === 1);
	await s.restart();
	await pause(3500);
	assert.ok(s.roam.summaries().length <= 1, "no second call");
	assert.equal(s.lists.length, 1, "no second question");
	await s.check();
});

test("together: a restart of the server in a compaction", async (t) => {
	const s = await terminal(t, { compactMs: 3000 });
	await s.session.prompt(`long ${"y ".repeat(60_000)}`); // a short session has nothing to compact
	void s.enter("/compact");
	await until("the compaction", () => s.agent.compaction !== undefined);
	await s.restart();
	await s.check();
});

for (const [when, side] of [["before Roam gets it", "up"], ["after Roam did it", "down"]])
	test(`together: a restart of the server in a move, ${when}`, async (t) => {
		const s = await terminal(t);
		s.user.choose = () => "No summary";
		s.proxy[side] = false;
		const main = s.peer.main();
		const moved = s.go().catch(() => {});
		if (side === "down") await until("the move", () => s.peer.main() !== main);
		else await pause(500);
		await s.restart();
		await Promise.race([moved, pause(20_000)]);
		await s.check();
	});

test("together: /fork while the question about the branch is open", async (t) => {
	const s = await terminal(t);
	let answer: (text: string) => void = () => {};
	s.user.choose = () => new Promise((resolve) => (answer = resolve));
	s.roam.summary({ text: "DONE" });
	const at = s.idOf('"first"');
	void s.go();
	await s.asked();
	s.type("a draft");
	const before = (await s.peer.sessions()).length;
	const result = await fork(s, at);
	assert.equal(result.cancelled, true);
	assert.deepEqual([s.typed(), s.at(), (await s.peer.sessions()).length], ["a draft", s.roam.session, before]);
	answer("Summarize");
	await until("the summary", () => s.sessionManager.buildSessionContext().messages.some(({ role }: { role: string }) => role === "branchSummary")).catch(() => assert.fail(JSON.stringify([s.notices, s.lists, s.roam.summaries().length])));
	assert.equal(s.typed(), "a draft");
	await s.check();
});
// biome-ignore-end lint/suspicious/noExplicitAny: see above
