// Roam's real server (test build, its own temp data) with a faux model and one session. No network.
// As a program, for demo.sh: `fixture.ts [tree | ext]` starts it without or with 1 plugin, writes the address and the tokens to the file CONN (mode 0600) and ends on SIGTERM.
// The terminal gets the address of a proxy: SIGUSR2 takes its network away and gives it back; after SIGHUP, its token is wrong;
// after SIGALRM, the answers of the server do not come, until the next cut.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer, ids, owner as machineOwner, person, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { testModelProvider, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { startProxy } from "./proxy.mjs";

/** The tree plugin, as a user installs it. */
export const TREE = fileURLToPath(new URL("../../tree/", import.meta.url));

/** A copy of the plugin, for a test that changes a file of it. */
export function treeCopy(t: TestContext) {
	const folder = mkdtempSync(join(tmpdir(), "roam-tree-"));
	t.after(() => rmSync(folder, { recursive: true }));
	cpSync(TREE, join(folder, "tree"), { recursive: true });
	symlinkSync(fileURLToPath(new URL("../../node_modules", import.meta.url)), join(folder, "node_modules"));
	return join(folder, "tree/");
}

export const slowTool = callAnswer("spike_slow", { ms: 60000 });

/** How long a worker of a real server goes on without a client. */
export const REAL_IDLE = 300_000;
/** The answers go by the number of answers the conversation has; the last one repeats. No script: no model. `compactMs`: how long a compaction waits. `idleMs`: how long a worker goes on without a client, 300 ms by default. */
export async function startRoam(script?: Parameters<typeof testModelProvider>[1]["script"], { plugins = [] as string[], compactMs = 0, idleMs = undefined as number | undefined } = {}) {
	const slowplug = fileURLToPath(new URL("./slowplug/", import.meta.url));
	// slowplug writes each model request to this file. A worker is a process of the server, so it gets the variable.
	const folder = mkdtempSync(join(tmpdir(), "roam-requests-"));
	const requests = join(folder, "requests");
	process.env.ROAMTUI_REQUESTS = requests;
	process.env.ROAMTUI_COMPACT = String(compactMs);
	const answers = (process.env.ROAMTUI_SUMMARY = join(folder, "summary"));
	/** What the calls for a branch summary get from now on: `text` or `error` after `ms`, or `hang`: nothing. */
	const summary = (answer: { text?: string; error?: string; ms?: number; hang?: boolean }) => writeFileSync(answers, JSON.stringify(answer));
	summary({});
	/** The calls for a branch summary until now: `{ pid, model, cacheRetention, reasoning, system, text }`. */
	const summaries = () => (existsSync(`${answers}.calls`) ? readFileSync(`${answers}.calls`, "utf8").trim().split("\n").map((call) => JSON.parse(call)) : []);
	let server = await testServer({ plugins: [slowplug, TEST_MODEL_PROVIDER, ...plugins], ...(idleMs && { idleMs }) }, context);
	const owner = await machineOwner(server, context);
	const { pi, model, session } = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const faux = () => testModelProvider(server, { workspace: pi, by: owner, script }, context);
		const model = script && ({ provider: await faux(), model: ids.model("faux-1"), thinking: "off" } as const);
		const by = { kind: "person", person: owner.person } as const;
		const made = await makeWorkspace(things, SessionWorkspace, { workspace: pi, name: "Demo", input: model ? { model } : {}, by }, ctx);
		return { pi, model, session: sessionOf(made.workspace) };
	}, context);
	const url = `ws://127.0.0.1:${server.port}/chord`;
	/** A person with a role in the session, or in `pi`: the place with all sessions. */
	const tokenOf = async (role: "viewer" | "participant" | "editor", place: string = session) =>
		server.token(await person(server, { name: role, in: [place as never], role }, context));
	/** An editor of the session who does not see the provider of its models. */
	const blind = async () => {
		const who = await person(server, { name: "blind", in: [session as never], role: "editor" }, context);
		const [party, by] = [who, owner].map(({ person }) => ({ kind: "person", person }) as const);
		await (await thingsStore(server.host, context)).setRole({ workspace: pi, thing: model?.provider, party, by, source: { kind: "manual" }, role: "none" } as never, context);
		return server.token(who);
	};
	/** Another session with the same model, or a project, as the owner makes it. */
	const make = async (name: string, { kind = SessionWorkspace.name as string, place = pi as string, input = (model ? { model } : {}) as object } = {}) => {
		const by = { kind: "person", person: owner.person } as const;
		return (await thingsStore(server.host, context)).makeWorkspace({ kind, workspace: place, name, input, by } as never, context);
	};
	const remove = async (workspace: string) =>
		(await thingsStore(server.host, context)).removeWorkspace({ workspace, parent: pi } as never, context);
	/** A person who may write to the session, and `leave`: it takes the right away. */
	const guest = async () => {
		const who = await person(server, { name: "guest", in: [session as never], role: "participant" }, context);
		const store = await thingsStore(server.host, context);
		const leave = () => store.unsetRole({ workspace: session as never, party: { kind: "person", person: who.person } }, context);
		return { token: server.token(who), leave };
	};
	/** A session on Roam's web page, and a token of the owner for a browser. */
	const page = async (of: string = session) => {
		const who = { person: owner.person, subject: owner.person, name: owner.name, provider: "test" };
		const signIn = { ...who, label: "page test", kind: "browser" } as const;
		const issued = await server.host.root(async (ctx) => (await ctx.get(SignIns, {})).issue(signIn, ctx), context);
		const path = `/w/${pi}/${of}?app=pi.coding.app`;
		return { origin: `http://127.0.0.1:${server.port}`, path, token: issued.token };
	};
	/** What a plugin of the server can do. */
	const asServer = <T>(work: Parameters<typeof server.host.root<T>>[0]) => server.host.root(work, context);
	/** Puts the changed code of a plugin in the server and in each worker that runs. */
	const apply = () => server.apply(context);
	const close = () => server.close(context).then(() => rmSync(folder, { recursive: true }));
	/** Stops the server and starts it again on the same data. It gives the new address and token of the owner. */
	const restart = async () => {
		server = await server.restart(context);
		return { url: `ws://127.0.0.1:${server.port}/chord`, token: server.token(owner) };
	};
	return { url, restart, dataDir: server.dataDir, token: server.token(owner), tokenOf, blind, make, remove, guest, page, pi, model, session, requests, summary, summaries, asServer, apply, close };
}

/** The messages of each model request as JSON, one text for each request. */
export const requestsOf = ({ requests }: { requests: string }) => readFileSync(requests, "utf8").trim().split("\n");

if (import.meta.main) {
	const plugins = process.argv.includes("tree") ? [TREE] : process.argv.includes("ext") ? [fileURLToPath(new URL("../../ext/", import.meta.url))] : [];
	const script = [
		...["ONE: the **first** answer.", "TWO: the second answer.", "THREE: the third answer.", slowTool],
		...["FIVE: an answer after the stop.", slowTool, "SEVEN: the last answer.\n<next>run the tests</next>"],
	];
	// Only /tree needs it: its question comes again after a cut, with no other client there.
	const idleMs = process.argv.includes("tree") ? REAL_IDLE : undefined;
	const roam = await startRoam(script, { plugins, idleMs, compactMs: Number(process.env.COMPACT_MS ?? 0) });
	const { url, session, dataDir } = roam;
	const { token } = await roam.page(); // a sign-in, as a user has: an upload needs one
	const reader = await roam.tokenOf("viewer");
	const proxy = await startProxy(url);
	writeFileSync(process.env.CONN!, `URL=${proxy.url}\nROAM_URL=${url}\nSESSION=${session}\nPI_ROAM_TOKEN=${token}\nREADER_TOKEN=${reader}\nDATA_DIR=${dataDir}\n`, { mode: 0o600 });
	process.on("SIGUSR2", () => (proxy.refuse = !proxy.refuse) && proxy.cut());
	process.on("SIGALRM", () => (proxy.down = false));
	process.on("SIGHUP", () => {
		proxy.expired = true;
		proxy.cut();
	});
	process.on("SIGTERM", () => void roam.close().then(() => process.exit(0)));
}
