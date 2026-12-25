// A real Roam server with the ports, the spy and a faux model. No network, no LLM.
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { startRoam } from "../../tui/test/fixture.ts";
import { attach } from "../../tui/src/link.mjs";

export const EXT = fileURLToPath(new URL("../", import.meta.url));
const REPO = join(EXT, "../../");

const folder = mkdtempSync(join(tmpdir(), "roam-ext-"));
after(() => rmSync(folder, { recursive: true }));

// A plugin must not be in the folder of another plugin, so the spy gets its own folder here.
const SPY = join(folder, "spy/");
mkdirSync(SPY);
cpSync(join(EXT, "test/spy.ts"), join(SPY, "worker.ts"));
writeFileSync(join(SPY, "plugin.json"), JSON.stringify({ name: "roamtui.spy", version: "0.1.0", title: "Spy", description: "Test only." }));
const peerDependencies = { "@earendil-works/pi-roam": "^1.11.0" };
writeFileSync(join(SPY, "package.json"), JSON.stringify({ name: "spy", version: "0.1.0", private: true, type: "module", peerDependencies }));
symlinkSync(join(REPO, "roam/node_modules"), join(folder, "node_modules"));

/** A copy of the ports in a copy of the repository's folders, so that a test can change or remove a file. */
export function copyOfExt(t: TestContext) {
	const repo = mkdtempSync(join(tmpdir(), "roam-ext-copy-"));
	t.after(() => rmSync(repo, { recursive: true }));
	const skipTests = { recursive: true, filter: (from: string) => !/node_modules|\/ext\/test/.test(from) };
	cpSync(EXT, join(repo, "roam/ext"), skipTests);
	const agent = "pi/.pi/agent";
	for (const lib of ["omp-lib", "skill-filter-lib", "extensions/acm.json"]) cpSync(join(REPO, agent, lib), join(repo, agent, lib), skipTests);
	symlinkSync(join(REPO, "roam/node_modules"), join(repo, "roam/node_modules"));
	return { plugin: join(repo, "roam/ext/"), agent: join(repo, agent), file: (name: string) => join(repo, name) };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until<T>(what: string, check: () => T | Promise<T>, ms = 20_000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
		const found = await check();
		if (found) return found;
	}
	throw new Error(`timeout: ${what}`);
}

// biome-ignore-start lint/suspicious/noExplicitAny: a test client that reads Roam's values as plain data
type Seen = { at: string; conversation: string; name: string; args: any; messages: any[]; tools: { name: string; parameters: any }[] };

/** A script for `codemode`: a subagent that works and answers. */
export const SPAWN = `return JSON.stringify(await tools.pi__subagents__tools__spawn({ name: "helper", task: "go", once: true }))`;

/** The text of a message, or of a tool result. */
export const textOf = ({ content }: any): string =>
	typeof content === "string" ? content : content.map((part: any) => part.text ?? "").join("");

export async function open(script: string[], plugins: string[] = [EXT]) {
	const file = join(folder, randomUUID());
	process.env.EXT_SPY = file; // a worker is a process of the server, so it gets the variable
	const roam = await startRoam(script, { plugins: [...plugins, SPY] });
	const link: any = await attach({ url: roam.url, session: roam.session, token: roam.token } as any);
	const views = new Map<string, any>();
	const branch = async (key: string = link.main()) => {
		const found = link.branch(key);
		if (!views.has(key)) {
			await found.onView((view: any) => views.set(key, view));
			await until(`view of ${key}`, () => views.has(key));
		}
		return found;
	};
	const idle = (key: string) => {
		const { docs } = views.get(key);
		return !docs["pi.live"]?.run && !docs["pi.inbox"]?.items?.length;
	};
	const history = async (key?: string): Promise<any[]> => (await branch(key)).history();
	const seen = (): Seen[] => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
	return {
		roam,
		link,
		branch,
		history,
		seen,
		/** Sends `text` and waits for the end of the run. */
		say: async (text: string, key: string = link.main()) => {
			await (await branch(key)).submit(text, "followUp", randomUUID());
			await until(`the run of ${text}`, () => JSON.stringify(views.get(key).entries).includes(text) && idle(key), 60_000);
		},
		/** The tool results of a branch, the oldest first. */
		results: async (key?: string): Promise<any[]> =>
			(await history(key)).filter(({ kind }) => kind === "pi.tool-result").map(({ id, model }) => ({ id, ...model[0] })),
		requests: () => seen().filter(({ at }) => at === "request"),
		calls: () => seen().filter(({ at }) => at === "tool"),
		close: async () => {
			link.close();
			await roam.close();
		},
	};
}
// biome-ignore-end lint/suspicious/noExplicitAny: see above
