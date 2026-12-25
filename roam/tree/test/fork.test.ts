// The copy of a session on Roam's real server (test build) with a faux model. The proof is the request that the model gets.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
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
const fill = (session: string, entries: object[]) =>
	roam.asServer(async (ctx) => (await ctx.get(Fill, { session } as any) as any).fill({ entries }, ctx));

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
// biome-ignore-end lint/suspicious/noExplicitAny: see above
