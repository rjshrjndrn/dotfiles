/**
 * /cc: keep a secret in pi's memory and give it to one bash call as
 * $SEC_NAME, without the value in chat, the session file or on disk.
 * Spec: sec-lib/model/Sec.tla.
 *
 *   /cc NAME      masked prompt, then store
 *   /cc -d NAME   remove
 *   /cc           list names
 *
 * The bash override redacts output before pi's accumulator, so the temp
 * log, stream updates, ACM and the JSONL see only [sec:NAME]. Exact match
 * only: a changed value (cut, rev, a hash) gets through.
 */
import { execFile } from "node:child_process";
import {
	createBashToolDefinition,
	createLocalBashOperations,
	type ExtensionAPI,
	type ToolResultEventResult,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { readClipboardText } from "../sec-lib/clipboard.ts";
import { backstopPatch, parseSecArgs } from "../sec-lib/command.ts";
import { envName } from "../sec-lib/names.ts";
import { redactingOps } from "../sec-lib/ops.ts";
import { SecretPrompt } from "../sec-lib/prompt.ts";
import { secSpawn } from "../sec-lib/spawn.ts";
import { getStore } from "../sec-lib/store.ts";

/** A crash core dump holds the heap. systemd-coredump writes it to disk. */
const limitCoreDumps = () => {
	execFile("prlimit", ["--pid", String(process.pid), "--core=0:0"], () => {});
};

// Code spans: pi's Markdown reads $...$ outside code as inline math and drops the $.
const note = (name: string) =>
	`Secret ${name} is in memory. In bash, use \`"$${envName(name)}"\`. It exists only in a command that names it. ` +
	`As a file: \`<(printf %s "$${envName(name)}")\`. Output shows it as \`[sec:${name}]\`. Do not print it or write it to files.`;

export default function sec(pi: ExtensionAPI, deps = { limitCore: limitCoreDumps, readClipboard: () => readClipboardText() }) {
	const store = getStore();
	const live = () => store.entries();

	pi.registerTool(
		createBashToolDefinition(process.cwd(), {
			operations: redactingOps(createLocalBashOperations(), live),
			spawnHook: (c) => secSpawn(c, live()),
		}),
	);

	// redactDeep keeps the shape, so the patch has the event's field types.
	// The model gets the full note. The screen shows one line.
	type Shown = { name: string; action: "injected" | "removed" };
	pi.registerMessageRenderer<Shown>("sec", (m, o, theme) => {
		const d = m.details ?? { name: /^Secret (\w+)/.exec(String(m.content))?.[1] ?? "?", action: "injected" };
		return new Text(theme.fg("dim", `secret $${envName(d.name)} ${d.action}`), o.outputPad, 0);
	});

	pi.on("tool_result", (event) => backstopPatch(event, live()) as ToolResultEventResult | undefined);

	pi.registerCommand("cc", {
		description: "Keep a secret in memory for bash as $SEC_NAME: /cc NAME, /cc -d NAME, /cc",
		handler: async (args, ctx) => {
			const a = parseSecArgs(args);
			if (a.kind === "error") return ctx.ui.notify(a.message, "error");
			if (a.kind === "list") {
				const names = store.names().map(envName);
				return ctx.ui.notify(names.length ? `Secrets: ${names.join(" ")}` : "No secrets.", "info");
			}
			if (a.kind === "del") {
				const gone = store.delete(a.name);
				if (!gone) return ctx.ui.notify(`No secret ${a.name}.`, "warning");
				const details: Shown = { name: a.name, action: "removed" };
				return pi.sendMessage({ customType: "sec", content: `Secret ${a.name} is removed.`, display: true, details }, { deliverAs: "nextTurn" });
			}
			if (!ctx.hasUI) return ctx.ui.notify("/cc needs the interactive UI for the masked prompt.", "error");
			const value = await ctx.ui.custom<string | undefined>(
				(tui, _theme, kb, done) =>
					new SecretPrompt(`Secret for ${a.name}`, done, {
						isPasteKey: (d) => kb.matches(d, "app.clipboard.pasteImage"),
						readClipboard: deps.readClipboard,
						requestRender: () => tui.requestRender(),
					}),
			);
			if (value === undefined) return ctx.ui.notify("Cancelled.", "info");
			store.set(a.name, value);
			deps.limitCore();
			const details: Shown = { name: a.name, action: "injected" };
			pi.sendMessage({ customType: "sec", content: note(a.name), display: true, details }, { deliverAs: "nextTurn" });
		},
	});
}
