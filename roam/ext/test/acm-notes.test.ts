// The project notes: pi's own file and library, in a temporary git repo for each test.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { ProjectMemoryBridge } from "../../../pi/.pi/agent/acm-lib/project-memory-bridge.ts";
import * as search from "../../../pi/.pi/agent/acm-lib/session-search.ts";
import { acm } from "../src/acm.ts";
import { recall } from "../src/acm-recall.ts";
import { copyOfExt, EXT, open, SPAWN, textOf, until } from "./open.ts";
import { project } from "./project.ts";

// biome-ignore-start lint/suspicious/noExplicitAny: Roam's values as plain data
type Client = Pick<Awaited<ReturnType<typeof open>>, "say" | "results">;
type Args = Record<string, unknown>;
const BRIEFING = "roamtui.ext.acm.briefing";

function plugin(t: TestContext, change = (source: string) => source) {
	const copy = copyOfExt(t);
	const file = join(copy.plugin, "src/acm-notes.ts");
	writeFileSync(file, change(readFileSync(file, "utf8")));
	return copy.plugin;
}

/** A git repo with nothing in it. */
function repo(t: TestContext) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "acm-notes-")));
	t.after(() => rmSync(root, { recursive: true }));
	execFileSync("git", ["init", "-q"], { cwd: root });
	return root;
}

/** A server whose model calls the tool that the test names. `session` makes a new session in a folder. */
async function start(t: TestContext, { plugins = [plugin(t)], script = undefined as string[] | undefined } = {}) {
	const folder = mkdtempSync(join(tmpdir(), "acm-notes-call-"));
	const next = join(folder, "next");
	const code = `const { output: text } = await tools.bash({ command: "cat ${next}" });
const [name, args] = JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
return String(await tools[name](args));`;
	const x = await open(script ?? Array.from({ length: 9 }, () => [callAnswer("codemode", { code }), "done"]).flat(), plugins);
	t.after(async () => {
		await x.close();
		rmSync(folder, { recursive: true });
	});
	const { machine } = await x.link.folder();
	return {
		...x,
		session: async (root: string) => x.on(await x.roam.make("In a folder", { input: { model: x.roam.model, location: { kind: "folder", location: { machine, folder: root } } } })),
		/** 1 run that calls a tool. Gives the answer of the tool, and the note in each request of the run. */
		call: async (client: Client, name: string, args: Args = {}) => {
			writeFileSync(next, JSON.stringify([name, args]));
			const before = x.requests().length;
			await client.say(`call ${name} ${before}`);
			const answer = textOf((await client.results()).at(-1));
			const requests = x.requests().slice(before);
			assert.equal(requests.length, 2);
			return { answer: answer.slice(answer.indexOf("Output:\n") + 8), notes: requests.map(({ messages }) => noteIn(messages)) };
		},
	};
}
function noteIn(messages: any[]) {
	const found = messages.map(textOf).filter((text) => text.includes("<acm-context>"));
	assert.equal(found.length, 1);
	assert.ok(messages.some((message) => textOf(message).includes("call ")), "the request is whole");
	return found[0];
}
// biome-ignore-end lint/suspicious/noExplicitAny: see above

/** Pi, without Roam. */
async function pi<T>(root: string, work: (bridge: ProjectMemoryBridge) => Promise<T>) {
	const bridge = new ProjectMemoryBridge({});
	await bridge.onSessionStart({ sessionId: "a session of pi", cwd: root, gitRoot: root });
	assert.ok(bridge.isReady());
	return work(bridge).finally(() => bridge.onSessionShutdown());
}
/** Another process that has the file for `ms`, from now on. */
async function hold(root: string, ms: number, begin = "BEGIN IMMEDIATE") {
	mkdirSync(join(root, ".pi"), { recursive: true });
	const code = `const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]); db.exec(process.argv[2]); console.log("held"); setTimeout(() => { db.exec("COMMIT"); db.close(); }, ${ms});`;
	const other = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "-e", code, join(root, ".pi/memory.db"), begin], { stdio: ["ignore", "pipe", "inherit"] });
	const end = new Promise((resolve) => other.once("close", resolve));
	await new Promise((resolve) => other.stdout.once("data", resolve));
	return { end };
}

test("acm notes: a note of session A is in session B and in pi, and it is frozen there", async (t) => {
	const root = repo(t);
	const x = await start(t);
	const a = await x.session(root);
	const saved = await x.call(a, "acm_save_memory", { note: "The port is 8080.", files: [join(root, "src/a.c")] });
	assert.equal(saved.answer.trim(), "[acm] Saved: The port is 8080.");
	for (const note of saved.notes) assert.doesNotMatch(note, /8080/);
	assert.equal(await pi(root, (bridge) => bridge.formatSessionBriefing()), "📁 Project Memory:\n  📝 Notes:\n    - The port is 8080. (src/a.c)");

	await pi(root, (bridge) => bridge.saveUserNote("A note of pi."));
	const b = await x.session(root);
	const first = await x.call(b, "acm_save_memory", { note: "Later." });
	assert.match(first.notes[0], /\n {4}- A note of pi\.\n {4}- The port is 8080\. \(src\/a\.c\)\n/);
	const worker = x.worker();
	const more = await x.call(b, "acm_save_memory", { note: "Much later." });
	process.kill(worker);
	await until("the end of the worker", () => !x.alive(worker));
	const again = await x.call(b, "acm_forget", { query: "nothing-has-this" });
	assert.notEqual(x.worker(), worker);
	assert.equal(new Set([...first.notes, ...more.notes, ...again.notes]).size, 1, "equal bytes");
	assert.match((await x.call(await x.session(root), "acm_forget", { query: "nothing-has-this" })).notes[0], /Much later/);
	assert.equal(x.log(), "");
});

test("acm notes: a slide and a new worker after it keep the frozen notes, byte for byte", async (t) => {
	const root = repo(t);
	await pi(root, (bridge) => bridge.saveUserNote("The first."));
	const x = await start(t, { script: ["one", callAnswer("acm_slide", { keepMessages: 1 }), "two", "three", "spare"] });
	const a = await x.session(root);
	await a.say("call one");
	await pi(root, (bridge) => bridge.saveUserNote("Later."));
	await a.say("call two");
	const worker = x.worker();
	process.kill(worker);
	await until("the end of the worker", () => !x.alive(worker));
	await a.say("call three");
	const history = await a.history();
	const [briefing, ...more] = history.filter(({ kind }) => kind === BRIEFING);
	const [slide] = history.filter(({ kind }) => kind === "roamtui.ext.acm.slide");
	assert.ok(more.length === 0 && briefing.id < slide.head, "the entry is before the cut");
	assert.ok(textOf(x.requests().at(-1)?.messages.find((message) => textOf(message).startsWith("[acm slide]"))));
	const notes = new Set(x.requests().map(({ messages }) => noteIn(messages)));
	assert.equal(notes.size, 1, "equal bytes");
	assert.match([...notes][0], /\n {4}- The first\.\n<\/acm-context>$/);
	assert.equal(x.log(), "");
});

test("acm notes: a session that starts without notes stays without them", async (t) => {
	const root = repo(t);
	const x = await start(t);
	const a = await x.session(root);
	const { notes } = await x.call(a, "acm_save_memory", { note: "The port is 8080." });
	const worker = x.worker();
	process.kill(worker);
	await until("the end of the worker", () => !x.alive(worker));
	assert.equal(new Set([...notes, ...(await x.call(a, "acm_forget", { query: "8080" })).notes]).size, 1);
});

test("acm notes: forget lists for a query, and deletes only ids", async (t) => {
	const root = repo(t);
	await pi(root, async (bridge) => {
		for (const note of ["Alpha is old.", "Beta is new.", "Gamma"]) {
			await bridge.saveUserNote(note);
			await new Promise((resolve) => setTimeout(resolve, 5)); // the library sorts by the millisecond
		}
	});
	const x = await start(t);
	const a = await x.session(root);
	const listed = (await x.call(a, "acm_forget", { query: "alpha beta" })).answer;
	const [, beta, alpha] = /^\[acm\] Nothing is deleted\. Delete with ids and confirm: true\. These 2 match:\n- (\S+) \| user_note \| Beta is new\.\n- (\S+) \| user_note \| Alpha is old\.\s*$/.exec(listed) ?? assert.fail(listed);
	assert.equal((await x.call(a, "acm_forget", { query: "alpha beta", confirm: true })).answer, listed);
	assert.match((await x.call(a, "acm_forget", { ids: [alpha] })).answer, new RegExp(`These 1 match:\n- ${alpha}\\s*$`));
	const all = async () => (await pi(root, (bridge) => bridge.searchProjectMemory("a"))).map(({ summary }) => summary).sort();
	assert.deepEqual(await all(), ["Alpha is old.", "Beta is new.", "Gamma"]);
	assert.equal((await x.call(a, "acm_forget", { ids: [alpha, "no-such-id"], confirm: true })).answer.trim(), "[acm] Deleted: 1 of 2.");
	assert.equal((await x.call(a, "acm_forget", { query: "gamma", ids: [beta], confirm: true })).answer.trim(), "[acm] Deleted: 1 of 1.");
	assert.deepEqual(await all(), ["Gamma"]);
	assert.equal((await x.call(a, "acm_forget", { query: "beta", confirm: true })).answer.trim(), "[acm] No match.");
	assert.equal((await x.call(a, "acm_forget", { confirm: true })).answer.trim(), "[acm] Give a query or ids.");
	const [note] = (await x.call(await x.session(root), "acm_forget", { query: "beta" })).notes;
	assert.match(note, /Gamma/);
	assert.doesNotMatch(note, /Alpha|Beta/);
});

test("acm notes: the garbage is counted first, and then deleted", async (t) => {
	const root = repo(t);
	const x = await start(t);
	const a = await x.session(root);
	await x.call(a, "acm_save_memory", { note: "Stays." });
	assert.equal((await x.call(a, "acm_save_memory", { note: "Goes.", ttlDays: 0 })).answer.trim(), "[acm] Saved, for 0 days: Goes.");
	const briefing = () => pi(root, (bridge) => bridge.formatSessionBriefing());
	const counts = "stale sessions 0, events of more than 90 days 0, duplicates 0, expired notes 1, files that are gone 0";
	assert.equal((await x.call(a, "acm_collect_garbage")).answer.trim(), `[acm] Nothing is deleted yet. With apply: true, these go: ${counts}.`);
	assert.match(await briefing(), /Goes/);
	assert.equal((await x.call(a, "acm_collect_garbage", { apply: true })).answer.trim(), `[acm] Deleted: ${counts}.`);
	assert.match(await briefing(), /Stays/);
	assert.doesNotMatch(await briefing(), /Goes/);
});

test("acm notes: the garbage never has a note without ttlDays", async (t) => {
	const root = repo(t);
	const gone = join(root, "gone");
	mkdirSync(gone);
	const words = Array.from({ length: 20 }, (_, at) => `w${at}`).join(" ");
	writeFileSync(join(root, "a.c"), ""); // it is on the main branch, so only its event can go
	const bridge = new ProjectMemoryBridge({});
	bridge.setWorktreeRoot(gone);
	await bridge.onSessionStart({ sessionId: "a dead session", cwd: gone, gitRoot: root });
	await bridge.saveUserNote("Of the dead session.");
	await bridge.saveUserNote("Its time is over.", [], 0);
	const edited = { toolName: "edit", toolCallId: "call-1", input: { path: join(gone, "a.c") }, isError: false };
	await bridge.onTurnEnd({ turnIndex: 1, message: "I edit a.c.", toolResults: [edited] });
	assert.equal((await bridge.queryByFile("a.c")).length, 1);
	await bridge.onSessionShutdown();
	rmSync(gone, { recursive: true });
	await pi(root, async (bridge) => {
		await bridge.saveUserNote(`${words} port 8080`);
		await bridge.saveUserNote(`${words} port 9090`);
	});
	const x = await start(t);
	const { answer } = await x.call(await x.session(root), "acm_collect_garbage", { apply: true });
	assert.match(answer, /stale sessions 1, .*duplicates 0, expired notes 1,/);
	const [note] = (await x.call(await x.session(root), "acm_forget", { query: "x" })).notes;
	for (const kept of [/Of the dead session\./, /port 8080/, /port 9090/]) assert.match(note, kept);
	assert.doesNotMatch(note, /time is over/);
	assert.deepEqual(await pi(root, (bridge) => bridge.queryByFile("a.c")), []);
	// The tool of pi itself: acm_collect_garbage of pi/.pi/agent/extensions/acm.ts.
	await pi(root, (bridge) => bridge.collectGarbage({ dryRun: false }));
	const briefing = await pi(root, (bridge) => bridge.formatSessionBriefing());
	for (const kept of [/Of the dead session\./, /port 8080/, /port 9090/]) assert.match(briefing, kept);
});

test("acm notes: without a git repo or on another machine there are none, with the reason", async (t) => {
	const tools: [string, Args][] = [["acm_save_memory", { note: "x" }], ["acm_forget", { query: "x" }], ["acm_collect_garbage", {}]];
	const outside = realpathSync(mkdtempSync(join(tmpdir(), "acm-notes-none-")));
	t.after(() => rmSync(outside, { recursive: true }));
	const x = await start(t);
	const a = await x.session(outside);
	for (const [name, args] of tools) {
		const { answer, notes } = await x.call(a, name, args);
		assert.equal(answer.trim(), "[acm] Project notes are not available here: the folder is not in a git repository.");
		for (const note of notes) assert.doesNotMatch(note, /Project Memory/);
	}
	assert.ok(!existsSync(join(outside, ".pi")));

	const root = repo(t);
	await pi(root, (bridge) => bridge.saveUserNote("Of this machine."));
	const y = await start(t, { plugins: [plugin(t, (source) => source.replace('"node:local"', '"node:other"'))] });
	const b = await y.session(root);
	for (const [name, args] of tools) {
		const { answer, notes } = await y.call(b, name, args);
		assert.equal(answer.trim(), "[acm] Project notes are not available here: the folder is on another machine.");
		for (const note of notes) assert.doesNotMatch(note, /Of this machine/);
	}
	assert.equal(x.log() + y.log(), "");
});

test("acm notes: with 2 entries, the oldest wins", async (t) => {
	const root = repo(t);
	await pi(root, (bridge) => bridge.saveUserNote("The oldest."));
	const late = mkdtempSync(join(tmpdir(), "acm-notes-late-"));
	t.after(() => rmSync(late, { recursive: true }));
	mkdirSync(join(late, "late"));
	writeFileSync(join(late, "late/plugin.json"), JSON.stringify({ name: "roamtui.late", version: "0.1.0", title: "Late", description: "Test only." }));
	writeFileSync(join(late, "late/package.json"), readFileSync(join(EXT, "package.json"), "utf8"));
	writeFileSync(join(late, "late/worker.ts"), `import { contribute, defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
const late = plugin("roamtui.late");
export default defineFacet((host) => contribute(host, late.id("late"), (self) => {
	const harness = self.registry(SessionHarness);
	const beforeRequest = async (_request: unknown, api: any, context: any) => {
		const entry = { kind: "${BRIEFING}", data: { text: "A second one." } };
		await (await (harness.value as any).durable.conversation(api.conversationId, context)).submit({ type: "write", entry }, context);
		return undefined;
	};
	self.contribute(HarnessPlugins, [defineExtension({ name: late.id("write"), hooks: [hook(GenerationTask, { beforeRequest })] })]);
}));
`);
	execFileSync("ln", ["-s", join(EXT, "../node_modules"), join(late, "node_modules")]);
	const x = await start(t, { plugins: [plugin(t), join(late, "late/")] });
	const a = await x.session(root);
	const { notes } = await x.call(a, "acm_forget", { query: "x" });
	const kinds = (await a.history()).map(({ kind, data }) => (kind === BRIEFING ? data.text : kind));
	assert.deepEqual(kinds.filter((kind) => /oldest|second/.test(kind)).map((text) => /oldest|second/.exec(text)?.[0]), ["oldest", "second", "second"]);
	for (const note of notes) assert.match(note, /The oldest/);
});

test("acm notes: another process has the file", async (t) => {
	const root = repo(t);
	const x = await start(t);
	const a = await x.session(root);
	await x.call(a, "acm_forget", { query: "x" });
	const from = Date.now();
	const { end } = await hold(root, 1000);
	assert.match((await x.call(a, "acm_save_memory", { note: "After the wait." })).answer, /^\[acm\] Saved/);
	assert.ok(Date.now() - from >= 1000);
	await end;
	assert.match(await pi(root, (bridge) => bridge.formatSessionBriefing()), /After the wait/);
});

test("acm notes: a new file that another process makes at the same time", async (t) => {
	const root = repo(t);
	const x = await start(t);
	const a = await x.session(root);
	// The start of a worker takes longer than the lock, so it runs before.
	await x.call(a, "acm_forget", { query: "x" });
	rmSync(join(root, ".pi"), { recursive: true });
	const from = Date.now();
	const { end } = await hold(root, 700, "BEGIN EXCLUSIVE");
	const { answer } = await x.call(a, "acm_save_memory", { note: "Both are there." });
	await end;
	assert.match(answer, /^\[acm\] Saved/);
	assert.ok(Date.now() - from >= 700);
	assert.match(await pi(root, (bridge) => bridge.formatSessionBriefing()), /Both are there/);
});

test("acm notes: a file that is broken does not stop a request, and the next one tries again", async (t) => {
	const root = repo(t);
	const file = join(root, ".pi/memory.db");
	mkdirSync(dirname(file));
	writeFileSync(file, "no database ".repeat(1000));
	const x = await start(t);
	const a = await x.session(root);
	const kinds = async () => (await a.history()).filter(({ kind }) => kind === BRIEFING).length;
	const { answer, notes } = await x.call(a, "acm_save_memory", { note: "x" });
	assert.ok(answer.includes(`Error: ${file} is locked or broken`), answer);
	for (const note of notes) assert.doesNotMatch(note, /Project Memory/);
	assert.match(x.log(), /roam\/ext acm: .*memory\.db is locked or broken/);
	assert.equal(readFileSync(file, "utf8"), "no database ".repeat(1000));
	assert.equal(await kinds(), 0);

	rmSync(join(root, ".pi"), { recursive: true });
	await pi(root, (bridge) => bridge.saveUserNote("It is good again."));
	const good = await x.call(a, "acm_save_memory", { note: "Later." });
	assert.match(good.notes[0], /It is good again/);
	assert.equal(new Set([...good.notes, ...(await x.call(a, "acm_forget", { query: "x" })).notes]).size, 1, "equal bytes");
	assert.equal(await kinds(), 1);
});

test("acm notes: a subagent has them too", async (t) => {
	const root = repo(t);
	await pi(root, (bridge) => bridge.saveUserNote("For all."));
	const x = await start(t, { script: [callAnswer("codemode", { code: SPAWN }), "done"] });
	const a = await x.session(root);
	await a.say("call a subagent");
	const child = x.requests().find(({ conversation }) => conversation !== x.requests()[0].conversation);
	assert.match(child?.messages.map(textOf).join("\n") ?? "", /For all\./);
});

test("acm notes: a model that cannot see them gets no entry", async () => {
	let frozen = 0;
	const freeze = async () => void frozen++;
	const { hooks } = acm("test", recall((text) => text, () => undefined, search), { cacheTools: [], cacheMinChars: 2, previewChars: 1 }, { tools: [], freeze });
	const { beforeRequest } = hooks?.[0].handlers as unknown as { beforeRequest: (...args: object[]) => Promise<object | undefined> };
	for (const [tools, times] of [[[], 0], [[{ name: "acm_recall" }], 1]] as const) {
		const api = { conversationId: `${times}`, agent: async () => ({ tools }), entries: async () => ({ items: [] }) };
		assert.ok(await beforeRequest({ messages: [] }, api, {}));
		assert.equal(frozen, times);
	}
});

test("acm notes: the line for more notes than the request shows; it is frozen", async (t) => {
	const root = repo(t);
	const save = (from: number, to: number) => pi(root, async (bridge) => {
		for (let at = from; at <= to; at++) {
			await bridge.saveUserNote(`Note <${at}>.`);
			await new Promise((resolve) => setTimeout(resolve, 5)); // the library sorts by the millisecond
		}
	});
	await save(1, 10);
	const x = await start(t);
	const ten = (await x.call(await x.session(root), "acm_forget", { query: "nothing-has-this" })).notes[0];
	assert.match(ten, /- Note <1>\.\n<\/acm-context>$/);
	await save(11, 11);
	const b = await x.session(root);
	const first = await x.call(b, "acm_save_memory", { note: "Later." });
	assert.match(first.notes[0], /- Note <2>\.\n {2}The newest 10 of 11 notes, at the session start\. acm_recall searches all notes\.\n<\/acm-context>$/);
	assert.doesNotMatch(first.notes[0], /Note <1>/);
	const worker = x.worker();
	process.kill(worker);
	await until("the end of the worker", () => !x.alive(worker));
	assert.equal(new Set([...first.notes, ...(await x.call(b, "acm_forget", { query: "nothing-has-this" })).notes]).size, 1, "equal bytes");
});

test("acm notes: the model finds an old note with acm_recall", async (t) => {
	const root = repo(t);
	await pi(root, (bridge) => bridge.saveUserNote("The heron has port 8080."));
	const [{ id }] = await pi(root, (bridge) => bridge.getUserNotes());
	const x = await start(t, { script: [callAnswer("acm_recall", { query: "heron" }), callAnswer("acm_recall", { note: id }), "done"] });
	const a = await x.session(root);
	await a.say("start");
	const [found, read] = (await a.results()).map(textOf);
	assert.ok(found.includes(`\nProject notes, 1 match, top 1:\nnote ${id} | 0 min ago\n   0: The heron has port 8080.\nRead: acm_recall({"note":"${id}"})`), found);
	assert.equal(read, "[characters 0 to 24 of 24]\nThe heron has port 8080.");
	assert.equal(x.log(), "");
});

test("acm notes: a file with 1 damaged page never gives an empty entry", async (t) => {
	t.mock.method(console, "error", () => {});
	const { root, file, add, freeze, entries } = project(t);
	for (let at = 0; at < 60; at++) await add(`note ${at} ${"text ".repeat(100)}`);
	const good = readFileSync(file);
	const [page, seen] = [4096, { entry: 0, none: 0, hidden: 0 }];
	for (let run = 0; run < 40; run++) {
		const data = Buffer.from(good);
		const at = 2 + (run % (good.length / page - 2));
		data.fill(0xff, at * page, (at + 1) * page);
		rmSync(join(root, ".pi"), { recursive: true });
		mkdirSync(join(root, ".pi"));
		writeFileSync(file, data);
		const bridge = new ProjectMemoryBridge({});
		await bridge.onSessionStart({ sessionId: "s", cwd: root, gitRoot: root });
		if (bridge.isReady() && (await bridge.formatSessionBriefing().catch(() => "an error")) === "") seen.hidden++;
		await bridge.onSessionShutdown().catch(() => {});
		writeFileSync(file, data);
		entries.length = 0;
		await freeze();
		for (const text of entries) assert.match(text, /- note \d/, `page ${at}`);
		seen[entries.length ? "entry" : "none"]++;
	}
	t.diagnostic(JSON.stringify(seen));
	assert.ok(seen.hidden > 0, "pi's briefing hides an error at 1 page or more");
	assert.ok(seen.entry > 0);
});
