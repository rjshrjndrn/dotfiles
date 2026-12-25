// The gate in a real worker of Roam (`testHarness`) with a faux model, in a repo of its own.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { builtInPlugin, ids, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export const LIB = at("../../../pi/.pi/agent/tla-gate-lib");

/** 2 more plugins, `a` and `z`: Roam runs their gates before and after ours, by name. The test sets `onGate`. */
const holder = (name: string) => ({
	"package.json": JSON.stringify({ name, type: "module", devDependencies: { "@earendil-works/pi-roam": "1.11.0" } }),
	"plugin.json": JSON.stringify({ name: `roamtui.${name}`, version: "0.1.0", title: "Hold", description: "For a test." }),
	"worker.ts": `import { defineFacet, plugin } from "@earendil-works/pi-roam/v1";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
export default defineFacet((_host, self) => {
	const hooks = [hook(ToolTask, { beforeTool: (call) => (globalThis as any).onGate?.("${name}", call) })];
	self.contribute(HarnessPlugins, [defineExtension({ name: plugin("roamtui.${name}").id("hold"), hooks })]);
});
`,
});

export type Call = readonly [tool: string, args: Record<string, unknown>];
export const write = (path: string, content = "new"): Call => ["write", { path, content }];
export const edit = (path: string): Call => ["edit", { path, edits: [{ oldText: "old", newText: "new" }] }];
export const check = (args: Record<string, unknown> = {}): Call => ["tlc_check", args];

/** A spec that counts to `max`. The checker says "ok" up to 2. */
export const spec = (max: number) =>
	`---- MODULE Foo ----\nEXTENDS Integers\nVARIABLE x\nInit == x = 0\nNext == x < ${max} /\\ x' = x + 1\nSpec == Init /\\ [][Next]_x\nSmall == x < 3\n====\n`;

/** A folder with a git repo: 1 guard, a spec that passes, guarded code. */
export function repo(t: TestContext, code = ["src/**"]) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "tla-gate-")));
	t.after(() => rmSync(root, { recursive: true }));
	execFileSync("git", ["init", "-q", root]);
	for (const dir of [".pi", "specs", "src"]) mkdirSync(join(root, dir));
	const put = (path: string, text: string) => writeFileSync(join(root, path), text);
	const guard = { name: "Foo", spec: "specs/Foo.tla", config: "specs/Foo.cfg", code };
	put(".pi/tla-gate.json", JSON.stringify({ guards: [guard] }));
	put("specs/Foo.tla", spec(2));
	put("specs/Foo.cfg", "SPECIFICATION Spec\nINVARIANT Small\nCHECK_DEADLOCK FALSE\n");
	for (const file of ["src/a.ts", "src/b.ts", "free.ts"]) put(file, "old");
	return { root, put, read: (path: string) => readFileSync(join(root, path), "utf8") };
}

/** A copy of the plugin and the library, in the folders that they have in this repo, with `a` and `z` beside the plugin. */
export function copy(t: TestContext, { checker = true } = {}) {
	const top = realpathSync(mkdtempSync(join(tmpdir(), "tla-gate-copy-")));
	t.after(() => rmSync(top, { recursive: true }));
	const lib = join(top, "pi/.pi/agent/tla-gate-lib");
	cpSync(LIB, lib, { recursive: true, filter: (path) => !path.endsWith("node_modules") });
	if (checker) symlinkSync(join(LIB, "node_modules"), join(lib, "node_modules"));
	cpSync(at("../"), join(top, "roam/tla-gate"), { recursive: true });
	for (const name of ["a", "z"]) {
		mkdirSync(join(top, "roam", name));
		for (const [file, text] of Object.entries(holder(name))) writeFileSync(join(top, "roam", name, file), text);
	}
	symlinkSync(at("../../node_modules"), join(top, "roam/node_modules"));
	return join(top, "roam");
}

// biome-ignore-start lint/suspicious/noExplicitAny: values of Roam as plain data
/** A session of Roam that works in `folder`. `prompt`: Roam sends the AGENTS.md files too. */
export async function start(t: TestContext, folder: string, { roam = copy(t), gate = true, prompt = false } = {}) {
	const own = ["a", ...(gate ? ["tla-gate"] : []), "z"].map((name) => join(roam, name));
	const server = await testServer({ plugins: [...own, TEST_MODEL_PROVIDER] }, context);
	const machine = (await server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: ThisDevice.name });
		return until(one.thing, (thing) => thing !== "", ctx);
	}, context)) as MachineId;
	const location = { machine, folder: ids.folder(folder) };
	const plugins = [...own, ...["environments", "tools", ...(prompt ? ["prompt"] : [])].map(builtInPlugin)];
	const harness = await testHarness(server, { plugins, location }, context);
	t.after(async () => {
		(globalThis as any).onGate = undefined;
		await harness.close(context).finally(() => server.close(context));
	});

	// A prompt is the number of its script. The model answers with the next message of that script, then with "done".
	const scripts: (readonly Call[])[][] = [];
	const seen: any[][] = [];
	const requests: any[] = [];
	const textOf = ({ content }: any) => (typeof content === "string" ? content : content.map((c: any) => c.text ?? "").join(""));
	const answer = (request: any) => {
		const { messages } = requests[requests.push(request) - 1];
		const from = messages.findLastIndex((m: any) => m.role === "user" && /prompt-\d+/.test(textOf(m)));
		const n = Number(/prompt-(\d+)/.exec(textOf(messages[from]))![1]);
		const after = messages.slice(from + 1);
		seen[n] = after.filter((m: any) => m.role === "toolResult").map((m: any) => ({ tool: m.toolName, error: m.isError, text: textOf(m) }));
		const calls = scripts[n]![after.filter((m: any) => m.role === "assistant").length];
		if (!calls) return fauxAssistantMessage([fauxText("done")]);
		return fauxAssistantMessage(calls.map(([tool, args]) => fauxToolCall(tool, args as any)), { stopReason: "toolUse" });
	};
	harness.respond(Array(200).fill(answer));

	const durable = async () => (await harness.harness(context)).durable;
	const second = async () => conversationKey((await (await durable()).createConversation({ ownership: { kind: "ownerless" } }, context)).id);
	/** Starts a run. Each argument is 1 answer of the model with its calls. `results` come at the end of the run. */
	const begin = async (conversation: any, ...messages: (readonly Call[])[]) => {
		const n = scripts.push(messages) - 1;
		const open = await harness.harness(context);
		const input = { text: `prompt-${n}`, requestId: crypto.randomUUID(), author: { kind: "person", person: "p", name: "P" } };
		const id = await open.submit(conversation, input as any, context);
		const results = open.durable.submission(id, context).then(async (s: any) => {
			await s.wait(context);
			return seen[n]!;
		});
		return { results };
	};
	const say = async (...messages: (readonly Call[])[]) => (await begin(undefined, ...messages)).results;
	return { harness, server, requests, begin, say, second, durable };
}
/** Holds the calls of `paths` before (`a`) or after (`z`) our gate until `free`. `here` comes when each path is held. */
export function hold(side: "a" | "z", paths: string[]) {
	const [gate, all] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
	let left = paths.length;
	(globalThis as any).onGate = async (at: string, call: any) => {
		if (at !== side || !paths.includes(call.arguments.path)) return;
		if (--left === 0) all.resolve();
		await gate.promise;
	};
	return { free: gate.resolve, here: all.promise };
}
// biome-ignore-end lint/suspicious/noExplicitAny: values of Roam as plain data
