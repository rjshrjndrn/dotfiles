// tla-gate. Blocks edits to code that a TLA+ spec guards until the spec passes
// the model checker (everystate). Design: tla-gate-lib/model/TlaGate.tla.
// Config: <dir>/.pi/tla-gate.json, found from the edited file (config.ts: findConfigDir),
// so one session can edit many repos and worktrees. Paths are relative to <dir>.
// Every config from the file's folder up to the git root applies: a file is guarded
// if any of them guards it, so a nested config cannot remove an outer guard.
//   {"guards":[{"spec":"specs/Foo.tla","config":"specs/Foo.cfg","code":["src/foo/**"]}]}
// Passes and the batch rule use the key "<dir>::<guard>".
// A broken config blocks every edit under its folder, except to its own file.
// An untrusted session (--no-approve) has no gate.
// Covers only the edit and write tools. bash and LSP edits are not gated.
// tlc_check {translate: true} writes the PlusCal translation, so it is a spec edit.
import { CONFIG_DIR_NAME, isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Type } from "typebox";
import { plusCalIssues, runCheck, snapshot, type CheckOutcome, type PlusCalIssue } from "../tla-gate-lib/check.ts";
import { CONFIG_FILE, ConfigCache, type Guard } from "../tla-gate-lib/config.ts";
import { classify, MessageGate, PassStore, realPath, toolPath, type Call } from "../tla-gate-lib/gate.ts";

const CHECK_TIMEOUT_MS = 120_000;
const GUARD_FORMAT = '{"guards":[{"name":"Foo","spec":"specs/Foo.tla","config":"specs/Foo.cfg","code":["src/foo/**"]}]}';

const key = (dir: string, g: Guard) => `${dir}::${g.name}`;
const checkCall = (dir: string, g: Guard) => `tlc_check ${JSON.stringify({ path: dir, guard: g.name })}`;
const pickGuard = (guards: Guard[], name?: string) =>
	name ? guards.find((g) => g.name === name) : guards.length === 1 ? guards[0] : undefined;

export default function tlaGate(pi: ExtensionAPI) {
	let configs = new ConfigCache(CONFIG_DIR_NAME);
	let cwd = process.cwd();
	let trusted = false;
	const gate = new MessageGate();
	const passes = new PassStore();

	pi.on("session_start", (_event, ctx) => {
		configs = new ConfigCache(CONFIG_DIR_NAME);
		cwd = ctx.cwd;
		trusted = ctx.isProjectTrusted();
		if (!trusted || !ctx.hasUI) return;
		const found = configs.lookup(cwd);
		if (found && "error" in found) ctx.ui.notify(`tla-gate: ${found.error}`, "error");
		else if (found?.guards.length) ctx.ui.setStatus("tla-gate", `tla-gate: ${found.guards.length} guard(s)`);
	});

	// One turn is one assistant message with its tool calls.
	pi.on("turn_start", () => gate.reset());

	pi.on("tool_call", (event, ctx) => {
		if (!ctx.isProjectTrusted()) return;
		if (event.toolName === "tlc_check") {
			const input = event.input as { path?: string; guard?: string; translate?: boolean };
			if (!input.translate) return;
			const found = configs.lookup(toolPath(input.path ?? ".", ctx.cwd));
			const guard = found && !("error" in found) ? pickGuard(found.guards, input.guard) : undefined;
			if (!found || !guard) return;
			const decision = gate.decide([{ name: key(found.dir, guard), guard: guard.name, dir: found.dir, kind: "spec", passed: false }]);
			if (!decision.allow) return { block: true, reason: `tlc_check with translate: true changes the spec. ${decision.reason}` };
			return;
		}
		if (!isToolCallEventType("edit", event) && !isToolCallEventType("write", event)) return;
		const abs = toolPath(event.input.path, ctx.cwd);
		let real: string;
		try {
			real = realPath(abs); // the file that the write changes, through symlinks
		} catch (e) {
			return { block: true, reason: `tla-gate cannot resolve the path: ${(e as Error).message}` };
		}
		const all = configs.lookupAll(real);
		const broken = all.find((l) => "error" in l && real !== join(l.dir, CONFIG_DIR_NAME, CONFIG_FILE));
		if (broken && "error" in broken) {
			return { block: true, reason: `tla-gate config is broken. Fix it, then run /reload: ${broken.error}` };
		}
		let calls: Call[];
		try {
			calls = all.flatMap((l) =>
				"error" in l
					? []
					: classify(real, ctx.cwd, l.guards, l.dir).map(({ guard, kind }) => ({
							name: key(l.dir, guard),
							guard: guard.name,
							dir: l.dir,
							kind,
							passed: kind === "code" && passes.passed(key(l.dir, guard), snapshot(guard).hash),
							check: checkCall(l.dir, guard),
						})),
			);
		} catch (e) {
			return { block: true, reason: `tla-gate cannot read the spec files: ${(e as Error).message}` };
		}
		const decision = gate.decide(calls);
		if (!decision.allow) return { block: true, reason: decision.reason };
	});

	pi.registerTool({
		name: "tlc_check",
		exposure: "deferred",
		label: "TLC Check",
		description:
			"Model-check the TLA+ spec of a tla-gate guard with everystate (TLC-compatible). " +
			"A pass unlocks edits to the code that the guard covers, until the spec files change. " +
			"On a failure it returns the violated property and the counterexample trace. " +
			"A spec with PlusCal fails when its TLA+ translation is stale or missing; translate: true writes the new translation into the .tla file, then checks it.",
		parameters: Type.Object({
			path: Type.Optional(
				Type.String({ description: "A file or folder in the repo whose .pi/tla-gate.json to use. Default: the cwd." }),
			),
			guard: Type.Optional(Type.String({ description: "Guard name. Optional when the config has one guard." })),
			config: Type.Optional(
				Type.String({ description: "A .cfg file name next to the guard spec, e.g. a bug variant that must fail. The run reports the result and never unlocks edits." }),
			),
			translate: Type.Optional(
				Type.Boolean({ description: "Write the PlusCal translation into the .tla file before the check. This is a spec edit." }),
			),
		}),
		async execute(_toolCallId, params, signal) {
			const text = (t: string, details: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text: t }], details });
			if (!trusted) return text("tla-gate is off: this project is not trusted.");
			const target = toolPath(params.path ?? ".", cwd);
			const found = configs.lookup(target);
			if (!found) return text(`No tla-gate config found for ${target}. Add one at <repo>/${CONFIG_DIR_NAME}/${CONFIG_FILE}: ${GUARD_FORMAT}`);
			if ("error" in found) return text(`tla-gate config is broken: ${found.error}`);
			const picked = pickGuard(found.guards, params.guard);
			if (!picked) return text(`Name a guard: ${found.guards.map((g) => g.name).join(", ")}`);
			let guard = picked;
			if (params.config !== undefined) {
				const cfg = join(dirname(picked.spec), params.config);
				const ok = basename(params.config) === params.config && params.config.endsWith(".cfg") && existsSync(cfg);
				if (!ok) return text(`config must be the name of a .cfg file next to ${basename(picked.spec)}, e.g. ${basename(picked.config)}`);
				guard = { ...picked, config: cfg };
			}
			const variant = guard !== picked;
			let snap = snapshot(guard);
			const issues = plusCalIssues(snap);
			const errors = issues.filter((i) => i.problem === "error");
			if (errors.length || (issues.length && !params.translate)) {
				return text(`FAIL ${guard.name}: ${issues.map(plusCalText).join("\n")}`, { guard: guard.name, status: "pluscal" });
			}
			for (const i of issues) if (i.problem !== "error") writeFileSync(join(dirname(guard.spec), i.file), i.output);
			if (issues.length) snap = snapshot(guard);
			const r = await runCheck(snap, { signal, timeoutMs: CHECK_TIMEOUT_MS });
			// The snapshot hash covers every .cfg, so only the guard's own config may record a pass.
			if (r.status === "ok" && !variant) passes.record(key(found.dir, guard), snap.hash);
			return text(format(guard, r, variant), { guard: guard.name, path: found.dir, status: r.status, distinct: r.distinct });
		},
	});
}

function plusCalText(i: PlusCalIssue): string {
	if (i.problem === "error") return `cannot translate the PlusCal in ${i.file}:\n${i.errors.join("\n")}`;
	const what = i.problem === "stale" ? `the TLA+ translation in ${i.file} is out of date` : `${i.file} has PlusCal but no translation`;
	return `${what}. Run tlc_check with translate: true to write the translation and check it.`;
}

function format(guard: Guard, r: CheckOutcome, variant = false): string {
	const name = variant ? `${guard.name} (${basename(guard.config)})` : guard.name;
	if (r.status === "ok") {
		const unlock = variant ? "A variant run does not unlock code edits." : "Code edits for this guard are allowed until a spec file changes.";
		return `PASS ${name}: ${r.distinct} distinct states, depth ${r.depth}. ${unlock}`;
	}
	const head = `FAIL ${name}: ${r.status}${r.name ? ` ${r.name}` : ""}${r.message ? `: ${r.message}` : ""}`;
	if (!r.trace?.length) return head;
	const steps = (r.trace as { action: string | null; state: Record<string, string> }[]).map((s, i) => {
		const vars = Object.entries(s.state).map(([k, v]) => `  ${k} = ${v}`).join("\n");
		return `State ${i + 1}: ${s.action ?? "Init"}\n${vars}`;
	});
	return `${head}\nCounterexample (${steps.length} states):\n${steps.join("\n")}`.slice(0, 20_000);
}
