// tla-gate. Blocks edits to code that a TLA+ spec guards until the spec passes
// the model checker (everystate). Design: tla-gate-lib/model/TlaGate.tla.
// Config: <cwd>/.pi/tla-gate.json, read only in a trusted project.
//   {"guards":[{"spec":"specs/Foo.tla","config":"specs/Foo.cfg","code":["src/foo/**"]}]}
// A broken config blocks every edit and write, except to the config file.
// Covers only the edit and write tools. bash and LSP edits are not gated.
import { CONFIG_DIR_NAME, isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { join, resolve } from "node:path";
import { Type } from "typebox";
import { runCheck, snapshot, type CheckOutcome } from "../tla-gate-lib/check.ts";
import { CONFIG_FILE, loadConfig, type Guard } from "../tla-gate-lib/config.ts";
import { classify, MessageGate, PassStore, type Call } from "../tla-gate-lib/gate.ts";

const CHECK_TIMEOUT_MS = 120_000;

export default function tlaGate(pi: ExtensionAPI) {
	let guards: Guard[] = [];
	let configError: string | undefined;
	let configPath = "";
	const gate = new MessageGate();
	const passes = new PassStore();

	pi.on("session_start", (_event, ctx) => {
		configPath = join(ctx.cwd, CONFIG_DIR_NAME, CONFIG_FILE);
		try {
			guards = loadConfig(ctx.cwd, { trusted: ctx.isProjectTrusted(), dirName: CONFIG_DIR_NAME }) ?? [];
			configError = undefined;
			if (guards.length && ctx.hasUI) ctx.ui.setStatus("tla-gate", `tla-gate: ${guards.length} guard(s)`);
		} catch (e) {
			guards = [];
			configError = (e as Error).message;
			if (ctx.hasUI) ctx.ui.notify(`tla-gate: ${configError}`, "error");
		}
	});

	// One turn is one assistant message with its tool calls.
	pi.on("turn_start", () => gate.reset());

	pi.on("tool_call", (event, ctx) => {
		if (!isToolCallEventType("edit", event) && !isToolCallEventType("write", event)) return;
		const path = event.input.path;
		if (configError) {
			if (resolve(ctx.cwd, path) === configPath) return;
			return { block: true, reason: `tla-gate config is broken, fix it first: ${configError}` };
		}
		const matches = classify(path, ctx.cwd, guards);
		if (!matches.length) return;
		let calls: Call[];
		try {
			calls = matches.map(({ guard, kind }) => ({
				name: guard.name,
				kind,
				passed: kind === "code" && passes.passed(guard.name, snapshot(guard).hash),
			}));
		} catch (e) {
			return { block: true, reason: `tla-gate cannot read the spec files: ${(e as Error).message}` };
		}
		const decision = gate.decide(calls);
		if (!decision.allow) return { block: true, reason: decision.reason };
	});

	pi.registerTool({
		name: "tlc_check",
		label: "TLC Check",
		description:
			"Model-check the TLA+ spec of a tla-gate guard with everystate (TLC-compatible). " +
			"A pass unlocks edits to the code that the guard covers, until the spec files change. " +
			"On a failure it returns the violated property and the counterexample trace.",
		parameters: Type.Object({
			guard: Type.Optional(Type.String({ description: "Guard name. Optional when the project has one guard." })),
		}),
		async execute(_toolCallId, params, signal) {
			const text = (t: string, details: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text: t }], details });
			if (configError) return text(`tla-gate config is broken: ${configError}`);
			if (!guards.length) return text(`No tla-gate guards here. Add them to ${configPath} (trusted projects only).`);
			const guard = params.guard ? guards.find((g) => g.name === params.guard) : guards.length === 1 ? guards[0] : undefined;
			if (!guard) return text(`Name a guard: ${guards.map((g) => g.name).join(", ")}`);
			const snap = snapshot(guard);
			const r = await runCheck(snap, { signal, timeoutMs: CHECK_TIMEOUT_MS });
			if (r.status === "ok") passes.record(guard.name, snap.hash);
			return text(format(guard, r), { guard: guard.name, status: r.status, distinct: r.distinct });
		},
	});
}

function format(guard: Guard, r: CheckOutcome): string {
	if (r.status === "ok") {
		return `PASS ${guard.name}: ${r.distinct} distinct states, depth ${r.depth}. Code edits for this guard are allowed until a spec file changes.`;
	}
	const head = `FAIL ${guard.name}: ${r.status}${r.name ? ` ${r.name}` : ""}${r.message ? `: ${r.message}` : ""}`;
	if (!r.trace?.length) return head;
	const steps = (r.trace as { action: string | null; state: Record<string, string> }[]).map((s, i) => {
		const vars = Object.entries(s.state).map(([k, v]) => `  ${k} = ${v}`).join("\n");
		return `State ${i + 1}: ${s.action ?? "Init"}\n${vars}`;
	});
	return `${head}\nCounterexample (${steps.length} states):\n${steps.join("\n")}`.slice(0, 20_000);
}
