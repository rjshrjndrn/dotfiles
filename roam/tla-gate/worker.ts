// The gate of pi's tla-gate extension for a worker of Roam, with the library of pi. Here all conversations of a session
// (the main one and the subagents) work in 1 process at the same time, so an open call also holds a lock for its guard.
// model/RoamGate.tla has the rules. Roam blocks a call when its gate throws, so each error here blocks.
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { type Context, contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { defineExtension, GenerationTask, type HookApi, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Check from "../../pi/.pi/agent/tla-gate-lib/check.ts";
import type * as Config from "../../pi/.pi/agent/tla-gate-lib/config.ts";
import type * as Gate from "../../pi/.pi/agent/tla-gate-lib/gate.ts";
import { gatePlugin } from "./plugin.ts";

// Roam refuses an import from outside the plugin folder, and it installs a link: the real folder is beside the library.
const load = createRequire(realpathSync(pluginFile("plugin.json")));
const LIB = "../../pi/.pi/agent/tla-gate-lib";
// All loads are late: when one fails, the gate must block. At the top of this file, Roam would go on without the gate.
const library = () => ({ ...(load(`${LIB}/config.ts`) as typeof Config), ...(load(`${LIB}/gate.ts`) as typeof Gate) });
const checker = (): typeof Check => {
	try {
		return load(`${LIB}/check.ts`);
	} catch (error) {
		const folder = dirname(load.resolve(`${LIB}/check.ts`));
		throw new Error(`tla-gate has no checker. Run: npm ci --prefix ${folder}\n${(error as Error).message}`);
	}
};

const DIR = ".pi";
const TIMEOUT_MS = 300_000; // as in pi: a spec of 55 million states takes 2 to 3 minutes
type CheckArgs = { path?: string; guard?: string; config?: string; translate?: boolean };
const key = (dir: string, guard: Config.Guard) => `${dir}::${guard.name}`;

export default defineFacet((host) => {
	contribute(host, gatePlugin.id("gate"), (self) => {
		const harness = self.registry(SessionHarness);
		let made: { configs: Config.ConfigCache; passes: Gate.PassStore } | undefined;
		const memory = () => {
			const { ConfigCache, PassStore } = library();
			return (made ??= { configs: new ConfigCache(DIR, { parents: true }), passes: new PassStore() });
		};
		/** What the open message of each conversation already changes. */
		const messages = new Map<string, Gate.MessageGate>();
		/** The lock: the calls between their gate and their end, by task. The end can come 2 times, or not at all. */
		const open = new Map<string, { conversation: string; calls: Gate.Call[] }>();
		// A second net, and no test needs it: in each run, `afterTool` came. A lost one would lock the guard until the worker
		// ends (model/RoamGate-bugLeak.cfg).
		const endMessage = (conversation: string) => {
			for (const [task, call] of open) if (call.conversation === conversation) open.delete(task);
		};

		/** The full path that Roam's tools use. */
		const place = async (path: string, api: Pick<HookApi, "conversationId">, ctx: Context) => {
			const location = await harness.value?.location(conversationKey(api.conversationId), ctx);
			const env = location && (await harness.value?.env(location, ctx));
			if (env?.id !== "node:local") throw new Error("tla-gate cannot read this folder.");
			const found = await env.absolutePath(path, ctx);
			if (!found.ok) throw found.error;
			return found.value;
		};
		const guardOf = (path: string, name?: string) => {
			const found = memory().configs.lookup(path);
			if (!found) throw new Error(`No tla-gate config found for ${path}. A person adds one at <repo>/${DIR}/tla-gate.json.`);
			if ("error" in found) throw new Error(`tla-gate config is broken: ${found.error}`);
			const guard = name ? found.guards.find((g) => g.name === name) : found.guards.length === 1 && found.guards[0];
			if (!guard) throw new Error(`Name a guard: ${found.guards.map((g) => g.name).join(", ")}`);
			return { dir: found.dir, guard };
		};
		/** The guards that a write of this file touches. */
		const touched = (path: string): Gate.Call[] => {
			const { classify, CONFIG_FILE, realPath } = library();
			const { configs, passes } = memory();
			const isConfig = (file: string) => basename(file) === CONFIG_FILE && basename(dirname(file)) === DIR;
			const real = realPath(path);
			if (isConfig(path) || isConfig(real))
				throw new Error("Only a person changes this file. It is active after the worker starts again.");
			return configs.lookupAll(real).flatMap((found) => {
				if ("error" in found) throw new Error(`tla-gate config is broken: ${found.error}`);
				return classify(real, found.dir, found.guards).map(({ guard, kind }) => {
					const name = key(found.dir, guard);
					const passed = kind === "code" && passes.passed(name, checker().snapshot(guard).hash);
					const check = `tlc_check ${JSON.stringify({ path: found.dir, guard: guard.name })}`;
					return { name, kind, passed, check, guard: guard.name, dir: found.dir };
				});
			});
		};

		const gate = hook(ToolTask, {
			beforeTool: async (call, api, ctx) => {
				const args = call.arguments as CheckArgs;
				const translate = call.name === "tlc_check" && args.translate === true;
				if (!translate && call.name !== "edit" && call.name !== "write") return;
				const path = await place(args.path ?? ".", api, ctx);
				// `edit` tries other spellings of a path that does not exist, and the gate would not see the file.
				if (call.name === "edit" && !existsSync(path))
					return { block: `No file at ${path}. Write the path exactly as it is on disk.` };

				// No `await` from here to the end: with one, a call of another conversation passes between the decision and
				// the lock (model/RoamGate-bugSplit.cfg).
				let calls: Gate.Call[];
				if (translate) {
					const { dir, guard } = guardOf(path, args.guard);
					const { plusCalIssues, snapshot } = checker();
					const written = plusCalIssues(snapshot(guard)).map(({ file }) => join(dirname(guard.spec), file));
					calls = [{ name: key(dir, guard), kind: "spec", passed: false, guard: guard.name, dir }, ...written.flatMap(touched)];
				} else calls = touched(path);
				const held = [...open.values()].flatMap((other) => other.calls);
				for (const { name, kind, guard } of calls) {
					const other = held.find((h) => h.name === name && h.kind !== kind);
					if (other)
						return {
							block: `Guard "${guard}": another call changes its ${other.kind} now. Send the edit again in the next message.`,
						};
				}
				const conversation = String(api.conversationId);
				const message = messages.get(conversation) ?? new (library().MessageGate)();
				messages.set(conversation, message);
				const decision = message.decide(calls);
				if (!decision.allow) return { block: decision.reason };
				open.set(String(api.taskId), { conversation, calls });
			},
			afterTool: (_call, _result, api) => void open.delete(String(api.taskId)),
		});
		const message = hook(GenerationTask, {
			beforeRequest: (_request, api) => {
				endMessage(String(api.conversationId));
				messages.delete(String(api.conversationId));
				return undefined;
			},
			onRunEnd: (_end, api) => endMessage(String(api.conversationId)),
		});

		// No `replay`: after a stop of the worker, Roam would run a translation again without the gate.
		const check = defineTool({
			name: "tlc_check",
			description:
				"Model-check the TLA+ spec of a tla-gate guard with everystate (TLC-compatible). " +
				"A pass unlocks edits to the code that the guard covers, until the spec files change. " +
				"On a failure it returns the violated property and the counterexample trace. " +
				"A spec with PlusCal fails when its TLA+ translation is stale or missing; translate: true writes the new translation into the .tla file, then checks it.",
			direct: true,
			parameters: {
				type: "object",
				properties: {
					path: { type: "string", description: "A file or folder in the repo of the guard. Default: the folder of the session." },
					guard: { type: "string", description: "Guard name. Optional when the config has one guard." },
					config: { type: "string", description: "A .cfg file name next to the guard spec, e.g. a bug variant that must fail. It never unlocks edits." },
					translate: { type: "boolean", description: "Write the PlusCal translation into the .tla file before the check. This is a spec edit." },
				},
				additionalProperties: false,
			},
			execute: async (args: CheckArgs, api, ctx: Context) => {
				const { dir, guard } = guardOf(await place(args.path ?? ".", api, ctx), args.guard);
				const { plusCalIssues, runCheck, snapshot } = checker();
				const variant = args.config !== undefined;
				const config = join(dirname(guard.spec), args.config ?? basename(guard.config));
				if (variant && !(basename(config) === args.config && config.endsWith(".cfg") && existsSync(config)))
					throw new Error(`config must be the name of a .cfg file next to ${basename(guard.spec)}`);
				const checked = variant ? { ...guard, config } : guard;
				let files = snapshot(checked);
				const issues = plusCalIssues(files);
				if (issues.some(({ problem }) => problem === "error") || (issues.length > 0 && !args.translate))
					return say(`FAIL ${guard.name}: ${issues.map(plusCalText).join("\n")}`);
				for (const issue of issues)
					if (issue.problem !== "error") writeFileSync(join(dirname(guard.spec), issue.file), issue.output);
				if (issues.length > 0) files = snapshot(checked);
				const result = await runCheck(files, { signal: ctx.abortSignal, timeoutMs: TIMEOUT_MS });
				if (result.status === "ok" && !variant) memory().passes.record(key(dir, guard), files.hash);
				return say(resultText(variant ? `${guard.name} (${args.config})` : guard.name, result, variant));
			},
		});
		self.contribute(HarnessPlugins, [
			defineExtension({ name: gatePlugin.id("gate"), tools: [check], hooks: [gate, message] }),
		]);
	});
});

const say = (text: string) => ({ output: [{ type: "text" as const, text }] });

function plusCalText(issue: Check.PlusCalIssue) {
	if (issue.problem === "error") return `cannot translate the PlusCal in ${issue.file}:\n${issue.errors.join("\n")}`;
	const what = issue.problem === "stale" ? "an old translation" : "no translation";
	return `${issue.file} has PlusCal but ${what}. Run tlc_check with translate: true to write the translation and check it.`;
}

function resultText(name: string, result: Check.CheckOutcome, variant: boolean) {
	if (result.status === "ok") {
		const unlock = variant
			? "A variant run does not unlock code edits."
			: "Code edits for this guard are allowed until a spec file changes.";
		return `PASS ${name}: ${result.distinct} distinct states, depth ${result.depth}. ${unlock}`;
	}
	const why = [result.status, result.name].filter(Boolean).join(" ") + (result.message ? `: ${result.message}` : "");
	const states = (result.trace ?? []) as { action: string | null; state: Record<string, string> }[];
	const steps = states.map(({ action, state }, n) =>
		[`State ${n + 1}: ${action ?? "Init"}`, ...Object.entries(state).map(([k, v]) => `  ${k} = ${v}`)].join("\n"),
	);
	const trace = steps.length > 0 ? [`Counterexample (${steps.length} states):`, ...steps] : [];
	return [`FAIL ${name}: ${why}`, ...trace].join("\n").slice(0, 20_000);
}
