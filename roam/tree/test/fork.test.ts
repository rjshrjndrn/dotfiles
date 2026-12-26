// The copy of a session on Roam's real server (test build) with a faux model. The proof is the request that the model gets.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { copyOfExt, EXT, open, textOf } from "../../ext/test/open.ts";
import { attach } from "../../tui/src/link.mjs";
import { page, setPrivate } from "../../tui/test/chat.mjs";
import { requestsOf, slowTool, startRoam, TREE, treeCopy } from "../../tui/test/fixture.ts";
import { until } from "../../tui/test/terminal.mjs";
import { Fill, Fork, Source } from "../contract.ts";

// biome-ignore-start lint/suspicious/noExplicitAny: a test client that reads Roam's values as plain data
type Roam = Awaited<ReturnType<typeof startRoam>>;
let roam: Roam;
before(async () => {
	const tool = callAnswer("codemode", { code: "return 6 * 7;" });
	roam = await startRoam(["ONE", tool, "TWO", "THREE", slowTool, "FIVE"], { plugins: [TREE] });
});
after(() => roam.close());

/** Does something with a session and closes the link. */
async function on<T>(session: string, does: (link: any) => Promise<T>): Promise<T> {
	const link: any = await attach({ url: roam.url, token: roam.token, session } as any);
	return does(link).finally(() => link.close());
}
const entriesOf = (session: string): Promise<any[]> => on(session, (link) => link.history());
/** Sends the texts and waits for each answer. Gives the last request. */
const ask = (session: string, ...texts: string[]) =>
	on(session, async (link) => {
		let view: any;
		await link.onView((value: any) => (view = value));
		for (const text of texts) {
			await until("the view", () => view);
			const last = await link.newest();
			await link.submit(text, "followUp", randomUUID());
			const answered = ({ id, model }: any) => id > last && model?.[0].role === "assistant" && model[0].stopReason === "stop";
			const done = () => view.docs["pi.live"]?.run === undefined && view.entries.some(answered);
			await until(`the answer to ${text.slice(0, 20)}`, done);
		}
		return messages(requestsOf(roam).at(-1) as string);
	});
const messages = (request: string) => JSON.parse(request).map(({ role, content }: any) => ({ role, content }));
/** A request in short: 1 text for each message. */
const short = (request: any[]) =>
	request
		.filter(({ role }) => role !== "system")
		.map(({ role, content }) => {
			const parts = content.map((part: any) => part.text ?? `<${part.name ?? part.type}>`).join("");
			return `${role}: ${parts.replace(/<sender[^>]*\/>\s*|^Script completed[^]*Output:/g, "").trim()}`;
		});
const newSession = (name: string, input?: object): Promise<string> => roam.make(name, input && { input });
const names = async () => (await on<any[]>(roam.session, (link) => link.sessions())).map(({ name }) => name).sort();

type Target = { session?: string; at?: number; name?: string; input?: object; conversation?: string };
/** `/fork` as the terminal calls it, by the person with this token. */
const fork = async ({ session = roam.session, at = 0, name = "copy", input, conversation = "1" }: Target, token = roam.token, url = roam.url) =>
	page({ url, token }, async (host: any) => {
		const { fork } = await host.get(Fork, {}, context);
		const own = { model: roam.model, ...input };
		return (await fork({ session, conversation, at, name, input: own }, context)).session as string;
	});
const fill = (session: string, entries: object[], { asServer } = roam) =>
	asServer(async (ctx) => (await ctx.get(Fill, { session } as any) as any).fill({ entries }, ctx));

test("a fork after a tool call: the next request has those turns with their roles, and the source stays", async () => {
	await ask(roam.session, "first", "use the tool", "third");
	const source = await entriesOf(roam.session);
	const at = source.findLast((entry) => JSON.stringify(entry).includes("TWO")).id;
	const copy = await fork({ at, name: "fork" });
	assert.ok((await entriesOf(copy)).every(({ kind }) => kind !== "pi.system")); // after a compaction, an old one would come back
	assert.deepEqual(short(await ask(copy, "other words")), [
		...["user: first", "assistant: ONE", "user: use the tool", "assistant: <codemode>"],
		...["toolResult: 42", "assistant: TWO", "user: other words"],
	]);
	assert.deepEqual(await entriesOf(roam.session), source);
	assert.equal(JSON.stringify((await entriesOf(copy)).at(-1)).includes("THREE"), true);
	assert.ok((await names()).includes("fork"));
});
test("a copy of the newest entry in a run: it has the open tool call and works, and the run goes on", async () => {
	const session = await newSession("running");
	await ask(session, "a", "b", "c");
	await on(session, async (link) => {
		let view: any;
		await link.onView((value: any) => (view = value));
		await link.submit("slow", "followUp", randomUUID());
		await until("the tool", () => view?.docs["pi.live"]?.tools?.length > 0);
		const before = await link.history();
		const copy = await fork({ session, at: await link.newest() });
		const request = short(await ask(copy, "after it"));
		assert.deepEqual(request.slice(-4, -2), ["user: slow", "assistant: <spike_slow>"]);
		assert.match(request.at(-2) as string, /^toolResult: Tool result unavailable/);
		assert.deepEqual([await link.history(), view.docs["pi.live"].tools.length], [before, 1]);
		await link.abort();
		await until("the end", () => view.docs["pi.live"]?.run === undefined);
	});
});
test("after a compaction: the copy sends the same request as the source", async () => {
	const session = await newSession("compacted");
	await ask(session, "a", `long ${"y ".repeat(60_000)}`, "c");
	await on(session, (link) => link.compact());
	const source = await entriesOf(session);
	assert.ok(source.some(({ kind }) => kind === "pi.compaction"));
	const copy = await fork({ session, at: source.at(-1).id });
	const request = await ask(copy, "next");
	assert.deepEqual(request, await ask(session, "next"));
	assert.match(short(request)[0] as string, /<summary>/);
});
test("only the server fills a session, and only an empty one", async () => {
	const session = await newSession("target");
	const entries = [{ kind: "pi.user", model: [{ role: "user", content: "false words", timestamp: 1 }] }];
	const asOwner = page(roam, async (host: any) => (await host.get(Fill, { session }, context)).fill({ entries }, context));
	await assert.rejects(asOwner, { code: "forbidden" });
	assert.deepEqual(await entriesOf(session), []);
	await ask(session, "of another client");
	const before = await entriesOf(session);
	await assert.rejects(fill(session, entries));
	assert.deepEqual(await entriesOf(session), before);
});
test("Roam checks the rights of the caller, and a refusal makes no session", async () => {
	const at = (await entriesOf(roam.session))[0].id;
	const place = await roam.make("elsewhere", { kind: "pi.coding.project", input: { folder: roam.dataDir } });
	const secret = await newSession("not for the editor", { shared: false });
	await fill(secret, [{ kind: "pi.user", model: [{ role: "user", content: "a secret", timestamp: 1 }] }]);
	const [{ id: first }] = await entriesOf(secret);
	const before = await names();
	const byEditor = fork({ session: secret, at: first }, await roam.tokenOf("editor", roam.pi));
	await assert.rejects(byEditor, { code: "forbidden", message: /nothing given here/ });
	const refused: [string, string, string][] = [
		["editor of another place", "editor", place],
		["viewer of all", "viewer", roam.pi],
		["participant of all", "participant", roam.pi],
		["editor of the session only", "editor", roam.session],
	];
	for (const [who, role, where] of refused)
		await assert.rejects(fork({ at }, await roam.tokenOf(role as "editor", where)), { code: "forbidden" }, who);
	for (const target of [{ at: 99_999 }, { at, conversation: "77" }]) await assert.rejects(fork(target), { code: "invalid" });
	const asServer = roam.asServer(async (ctx) => (await ctx.get(Fork, {}) as any).fork({ session: roam.session, conversation: "1", at, name: "x", input: {} }, ctx));
	await assert.rejects(asServer, { code: "forbidden" });
	const reader = page({ url: roam.url, token: await roam.tokenOf("editor", place) }, async (host: any) =>
		(await host.get(Source, { session: roam.session }, context)).part({ conversation: "1", at }, context),
	);
	await assert.rejects(reader, { code: "forbidden" });
	assert.deepEqual(await names(), before);
	await fork({ at, name: "by an editor" }, await roam.tokenOf("editor", roam.pi));
	assert.deepEqual(await names(), [...before, "by an editor"].sort());
});
const infoOf = (session: string, { asServer } = roam) =>
	asServer(async (ctx) => {
		const { info } = (await ctx.get(Workspace, { workspace: session } as any)) as any;
		return until("the info", () => info.value);
	});
test("a session that is not there any more: refused, and no session is made", async () => {
	const session = await newSession("removed");
	await ask(session, "a");
	const [{ id: at }] = await entriesOf(session);
	await roam.remove(session);
	const before = await names();
	await assert.rejects(fork({ session, at }), { code: "forbidden" });
	assert.deepEqual(await names(), before);
});
test("the copy of a private session is private, whatever the client says", async () => {
	const session = await newSession("private", { shared: false });
	await fill(session, [{ kind: "pi.user", model: [{ role: "user", content: "a secret", timestamp: 1 }] }]);
	const [{ id: at }] = await entriesOf(session);
	const copy = await fork({ session, at, input: { shared: true } });
	assert.equal((await infoOf(copy)).private, true);
});
/** A server whose plugin has a fault: in `file`, `code` is `fault`. */
async function withFault(t: TestContext, ...faults: [file: string, code: string, fault: string][]) {
	const folder = treeCopy(t);
	for (const [file, code, fault] of faults) {
		const text = readFileSync(folder + file, "utf8");
		assert.equal(text.split(code).length, 2, code);
		writeFileSync(folder + file, text.replace(code, fault));
	}
	const own = await startRoam(["ONE"], { plugins: [folder] });
	t.after(() => own.close());
	const link: any = await attach(own as any);
	t.after(() => link.close());
	await link.submit("first", "followUp", randomUUID());
	await until("the answer", async () => (await link.history()).some(({ kind }: any) => kind === "pi.assistant"));
	const copy = async () => fork({ session: own.session, at: await link.newest(), input: { model: own.model } }, own.token, own.url);
	return { own, link, copy };
}
const UNKNOWN = { code: "roamtui.tree.unknown" };
test("no fill: the result is unknown, not a copy", async (t) => {
	const { copy } = await withFault(t, ["server.ts", "self.registry(ServerRuntime)", "{ value: undefined } as any"]);
	await assert.rejects(copy(), UNKNOWN);
});
test("a new session that never gets ready: the wait ends, and the result is unknown", async (t) => {
	const never = ["worker.ts", "value?.known === true", "false"] as const;
	const { copy } = await withFault(t, [...never], ["server.ts", "30_000", "1_000"]);
	await assert.rejects(copy(), UNKNOWN);
});
test("a session made private while the copy is read: the copy is private", async (t) => {
	const slow = "await new Promise((r) => setTimeout(r, 2000));";
	const { own, link, copy } = await withFault(t, ["worker.ts", "// Roam writes the system prompt", `${slow}\n// Roam writes the system prompt`]);
	const made = copy();
	await new Promise((r) => setTimeout(r, 1000));
	assert.equal((await link.sessions()).length, 1);
	await setPrivate(own, true);
	assert.equal((await infoOf(await made, own)).private, true);
});
test("a copy of 8 MB: more than 1 frame of the link", async () => {
	const session = await newSession("large");
	const message = (role: string, text: string) => ({ role, content: [{ type: "text", text }], timestamp: 1 });
	const [{ model }] = (await entriesOf(roam.session)).filter(({ kind }) => kind === "pi.assistant");
	const entry = (n: number) => {
		const text = `${n} ${"x".repeat(4000)}`;
		if (n % 2 === 0) return { kind: "pi.user", model: [message("user", text)] };
		return { kind: "pi.assistant", model: [{ ...model[0], content: [{ type: "text", text }] }] };
	};
	await fill(session, Array.from({ length: 2000 }, (_, n) => entry(n)));
	const source = await entriesOf(session);
	const copy = await entriesOf(await fork({ session, at: source.at(-1).id }));
	assert.deepEqual([copy.length, copy.map(({ model }) => model)], [2000, source.map(({ model }) => model)]);
});

// The pins of acm (../../ext) in a copy. These tests start their own servers, so they come last.
const COPY = "[acm copy] From the source session: its ids open other entries here. Search with a query.\n";
const pinCall = (id: number, action: string) => callAnswer("acm_pin", { ids: [id], action });
/** The first entry of a copy. */
const KEPT = 7;
/**
 * A session with a pin of its first message (id 8), a slide, and 1 more turn. The faux model answers by the number of answers in
 * the request. So the copy goes on with "three", then the 2 answers of `middle`, then a slide.
 */
async function withAcm(t: TestContext, middle: string[]) {
	const x = await open([pinCall(8, "pin"), "one", "two", "three", ...middle, callsAnswer([{ tool: "acm_slide", args: { keepMinutes: 0 } }])], [EXT, TREE]);
	t.after(() => x.close());
	for (const text of ["KEEP this", "old", "older", "to the middle", "THE QUESTION", "one more"]) await x.say(text);
	const copyOf = async (session: string, at: number) => {
		const copy = await fork({ session, at, input: { model: x.roam.model } }, x.roam.token, x.roam.url);
		const link = await x.on(copy);
		const from = x.requests().length;
		/** The texts of each request of this copy until now, without Roam's own and the name of the person. */
		const requests = () => x.requests().slice(from).map(({ messages }) => messages.filter(({ role }) => role !== "system").map((message) => textOf(message).replace(/<sender[^>]*\/>\s*/g, "")));
		return { ...link, copy, requests };
	};
	return { x, copyOf };
}
const count = (texts: string[], part: string) => texts.join("\n").split(part).length - 1;
const newest = async ({ history }: { history: () => Promise<any[]> }) => (await history()).at(-1).id;

test("acm: a copy has the pins and the carried questions of the source 1 time, also after a slide and in a copy of it", async (t) => {
	const { x, copyOf } = await withAcm(t, [callAnswer("acm_recall", { id: KEPT }), "five"]);
	const source = await x.history();
	const y = await copyOf(x.roam.session, await newest(x));
	await y.say("in the copy");
	const [kept, ...rest] = await y.history();
	const old = ["KEEP this", "old", "older", "to the middle", "THE QUESTION"].map((text) => `[user]\n${text}`).join("\n\n");
	const plain = (text: string) => text.replace(/<sender[^>]*\/>\s*/g, "");
	assert.deepEqual([kept.id, kept.kind, plain(textOf(kept.model[0]))], [KEPT, "roamtui.ext.acm.kept", old]);
	assert.ok(rest.every(({ kind }) => kind !== "roamtui.ext.acm.pin" && kind !== kept.kind));
	const [first] = y.requests();
	assert.deepEqual([first[1], count(first, "KEEP this"), count(first, "[user]\nTHE QUESTION")], [old, 2, 1], "the note of the slide has it too");
	assert.ok(first[2].startsWith(`${COPY}[acm slide] The entries before `));
	assert.equal(first.filter((text) => text.startsWith(`${COPY}[acm] Slide requested: `)).length, 1);
	assert.deepEqual(await x.history(), source);

	const early = await copyOf(y.copy, await newest(y));
	await early.say("in the second copy");
	const [again] = early.requests();
	assert.deepEqual(again.slice(1, first.length), first.slice(1), "no line and no text comes 2 times");

	await y.say("read it");
	assert.equal(plain(textOf((await y.results()).at(-1))).split("\n").slice(1).join("\n"), old);
	await y.say("LATER");
	const after = y.requests().at(-1) as string[];
	const own = ["one more", "in the copy", "read it", "LATER"];
	assert.equal(after[1], `[pinned:${KEPT} user]\n${old}`);
	assert.deepEqual(after.slice(2, 6).map((text) => text.replace(/^\[carried:\d+ user\]\n/, "")), own);
	const late = await copyOf(y.copy, await newest(y));
	await late.say("in the last copy");
	const [last] = late.requests();
	assert.equal(last[1], [old, ...own.map((text) => `[user]\n${text}`)].join("\n\n"));
	for (const texts of [...y.requests(), ...early.requests(), ...late.requests()]) {
		assert.equal(count(texts, "did not land"), 0);
		assert.ok(texts.every((text) => count([text], COPY) <= 1));
		assert.ok(texts.filter((text) => text.startsWith("[pinned:")).every((text) => text.includes("KEEP this")));
	}
	assert.equal(x.log(), "");
});
test("acm: an unpin in the copy removes the kept text at the next slide", async (t) => {
	const { x, copyOf } = await withAcm(t, [pinCall(KEPT, "unpin"), "five"]);
	const y = await copyOf(x.roam.session, await newest(x));
	for (const text of ["in the copy", "unpin it", "slide"]) await y.say(text);
	assert.equal(count(y.requests()[0], "[user]\nKEEP this"), 1);
	assert.equal(count(y.requests().at(-1) as string[], "KEEP this"), 0);
});
test("acm: a pin of an entry that is in the copy is no pin there", async (t) => {
	const { x, copyOf } = await withAcm(t, ["four", "five"]);
	const y = await copyOf(x.roam.session, (await x.history()).find(({ model }) => model?.[0].role === "assistant" && textOf(model[0]) === "one").id);
	await y.say("in the copy");
	const [texts] = y.requests();
	assert.deepEqual([texts[1], count(texts, "KEEP this"), count(texts, "[pinned:")], ["KEEP this", 1, 0]);
	assert.ok(texts.includes(`${COPY}[acm] Pinned: 8.`));
	assert.ok((await y.history()).every(({ kind }) => !/acm\.(pin|kept)$/.test(kind)));
});

const user = (text: string, timestamp: number) => ({ role: "user", content: [{ type: "text", text }], timestamp });
const PLAIN = [{ kind: "pi.user", model: [user("a", 1)] }, { kind: "roamtui.ext.shell", model: [user("Ran `x`", 2)] }];
const OF_ACM = [...PLAIN, { kind: "roamtui.ext.acm.pin", data: { add: [{ id: 1, at: 1 }] } }, { kind: "roamtui.ext.acm.slide", model: [user("[acm slide]", 3)], data: { call: "s" } }];
/** What a copy of a session with these entries has. */
async function copied(own: any, entries: object[]) {
	const session = await own.make("filled", { input: { model: own.model } });
	await fill(session, entries, own);
	const read = (of: string) => page({ url: own.url, token: own.token }, async () => {
		const link: any = await attach({ url: own.url, token: own.token, session: of } as any);
		return link.history().finally(() => link.close()) as Promise<any[]>;
	});
	const at = (await read(session)).at(-1).id;
	const copy = await fork({ session, at, input: { model: own.model } }, own.token, own.url);
	return (await read(copy)).map(({ kind, model, data }: any) => ({ kind, ...(model && { model }), ...(data && { data }) }));
}
test("acm: without `ext`, the copy is the list of the source, and the history is not read", async (t) => {
	assert.deepEqual(await copied(roam, OF_ACM), OF_ACM);
	const { own } = await withFault(t, ["worker.ts", "source.entries(", "new Promise<never>(() => {}) ?? source.entries("]);
	assert.deepEqual(await copied(own, OF_ACM), OF_ACM);
});
for (const [name, file, code, fault, entries, log] of [
	["a session with no entry of acm", "src/acm.ts", "", "", PLAIN, /^$/],
	["an `ext` without `forCopy`", "src/acm.ts", "{ name, forCopy, ", "{ name, ", OF_ACM, /^$/],
	["a `forCopy` that throws", "src/acm.ts", "{ name, forCopy, ", '{ name, forCopy: () => { throw new Error("NO COPY"); }, ', OF_ACM, /roamtui\.tree\.fork.*NO COPY/],
] as const)
	test(`acm: ${name}: the copy is the list of the source`, async (t) => {
		const { plugin } = copyOfExt(t);
		const text = readFileSync(plugin + file, "utf8");
		if (code) assert.equal(text.split(code).length, 2, code);
		writeFileSync(plugin + file, text.replace(code, fault));
		const x = await open(["one"], [plugin, TREE]);
		t.after(() => x.close());
		assert.deepEqual(await copied(x.roam, [...entries]), entries);
		assert.match(x.log(), log);
	});
// biome-ignore-end lint/suspicious/noExplicitAny: see above
