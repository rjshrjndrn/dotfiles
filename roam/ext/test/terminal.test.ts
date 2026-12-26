// The rows and the step list of `omp` in the terminal, with `--extension`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { slowTool, TREE } from "../../tui/test/fixture.ts";
import { EXT, open, until } from "./open.ts";

const FILE = join(EXT, "terminal/omp.ts");
const PROGRAM = fileURLToPath(new URL("../../tui/bin/pi-roam-tui.mjs", import.meta.url));
// A server of its own, never the user's. Not a mise shim: with the empty home of a test, it is slow.
const TMUX = spawnSync("sh", ["-c", "type -ap tmux 2>/dev/null || which -a tmux"], { encoding: "utf8" })
	.stdout.split("\n")
	.map((line) => line.trim())
	.find((path) => path.startsWith("/") && !path.includes("/mise/shims/"));
/** A server and a session of this process only: 2 runs at the same time do not disturb each other. */
const NAME = `roam-ext-${process.pid}`;
const tmux = (...args: string[]) => spawnSync(TMUX as string, ["-L", NAME, "-f", "/dev/null", ...args], { encoding: "utf8" }).stdout;

test("terminal: 1 row for each call, and the list of the branch above the input", { skip: !TMUX && "no tmux" }, async (t) => {
	const todo = (args: object) => callAnswer("todo", { i: "Keep the list", ...args });
	const x = await open(
		[todo({ op: "init", items: ["Read it", "Fix it", "Test it"] }), "MADE", todo({ op: "done", task: "Read it" }), slowTool, "END"],
		[EXT, TREE],
	);
	const screen = () => tmux("capture-pane", "-p", "-t", NAME);
	const see = (text: string | RegExp) =>
		until(`${text} on the screen:\n${screen()}`, () => (typeof text === "string" ? screen().includes(text) : text.test(screen())));
	t.after(async () => {
		tmux("kill-session", "-t", NAME);
		await x.close();
	});
	const { url, session, token } = x.roam;
	const command = `exec '${process.execPath}' --disable-warning=ExperimentalWarning '${PROGRAM}' --url ${url} --session ${session} --extension '${FILE}'`;
	tmux("new-session", "-d", "-s", NAME, "-x", "110", "-y", "50", "-e", `PI_ROAM_TOKEN=${token}`, "-e", "TERM=xterm-256color", command);
	await see(/\d%/);

	await x.say("make a list"); // another client
	await see("MADE");
	await see(/✓ todo +Keep the list/);
	await see("TODO 0/3");
	assert.ok(!screen().includes('"items"'), screen());

	await (await x.branch()).submit("mark it", "followUp", crypto.randomUUID());
	await see("TODO 1/3"); // in the run
	assert.ok(screen().includes("☑ Read it"));
	tmux("send-keys", "-t", NAME, "Escape");
	await see("MADE");
	await until("the stop", async () => (await x.results()).length === 3);

	tmux("send-keys", "-t", NAME, "/tree", "Enter");
	await see("Session Tree");
	tmux("send-keys", "-t", NAME, "MADE", "Enter");
	await see("TODO 0/3");
	await see("Summarize branch?");
	tmux("send-keys", "-t", NAME, "Enter"); // "No summary"
	await until("the question goes", () => !screen().includes("Summarize branch?"));

	tmux("send-keys", "-t", NAME, "/todo", "Enter");
	await until("the list goes", () => !screen().includes("TODO"));
});

// biome-ignore-start lint/suspicious/noExplicitAny: a stand-in for pi's screen
/** The extension as pi loads it, with a screen and a session that the test sets. */
async function loaded(t: TestContext, file = FILE) {
	const dir = mkdtempSync(join(tmpdir(), "roam-ext-pi-"));
	t.after(() => rmSync(dir, { recursive: true }));
	const { extensions, errors } = await discoverAndLoadExtensions([file], dir, dir);
	assert.deepEqual(errors, []);
	const extension = extensions[0] as any;
	const theme = { fg: (_: string, text: string) => text, bg: (_: string, text: string) => text, bold: (text: string) => text, strikethrough: (text: string) => text };
	let widget: any;
	const entries: object[] = [];
	const ui = {
		setHiddenThinkingLabel() {},
		notify() {},
		setWidget: (_key: string, make: (...args: unknown[]) => unknown) => void (widget = make({ requestRender() {} }, theme)),
	};
	const ctx = { hasUI: true, ui, sessionManager: { getBranch: () => entries, getEntries: () => entries } };
	const fire = async (type: string, more: object = {}) => {
		for (const handler of extension.handlers.get(type) ?? []) await handler({ type, ...more }, ctx);
	};
	const add = (message: object) => entries.push({ type: "message", id: String(entries.length), message });
	/** The lines of the row of this call. */
	const row = (id: string, redraw = () => {}) => {
		const def = extension.toolRenderers[0]("read", () => undefined);
		const state = {};
		return def.renderCall({ i: `why ${id}` }, theme, { toolCallId: id, state, invalidate: redraw, outputPad: 0 }).render(80) as string[];
	};
	return { extension, entries, fire, add, row, ctx, list: () => widget.render(80).join("\n") };
}
// biome-ignore-end lint/suspicious/noExplicitAny: see above
const said = (name: string, ...ids: string[]) => ({
	...{ role: "assistant", timestamp: 1, content: ids.map((id) => ({ type: "toolCall", id, name, arguments: {} })) },
});

test("terminal: the list after each result of `todo`, and after a move", async (t) => {
	const { extension, entries, fire, add, list, ctx } = await loaded(t);
	assert.deepEqual([...extension.tools.keys()], [], "the tool is on Roam");
	const result = (toolCallId: string, task: string, more: object = {}) => {
		const phases = [{ name: "Tasks", tasks: [{ content: task, status: "pending" }] }];
		return { role: "toolResult", toolCallId, toolName: "todo", content: [], details: { op: "init", phases }, isError: false, timestamp: 1, ...more };
	};
	const arrives = async (message: object) => {
		await fire("message_end", { message });
		add(message);
	};
	await fire("session_start");
	assert.equal(list(), "");
	await arrives(said("todo", "a", "b"));
	await arrives(result("a", "OLD"));
	assert.match(list(), /OLD/);
	await arrives(result("b", "NEW"));
	await arrives(result("d", "BAD", { isError: true }));
	assert.match(list(), /NEW/);
	await extension.commands.get("todo").handler("", ctx);
	await arrives({ ...result("c", "OTHER"), toolName: "bash" });
	assert.equal(list(), "", "a list that the person hides stays away");
	await fire("session_start");
	assert.match(list(), /NEW/);
	entries.length = 0;
	await fire("session_tree");
	assert.equal(list(), "");
});

test("terminal: the rows of a session that is there at the start", async (t) => {
	const { fire, add, row } = await loaded(t);
	const redraws = { old: 0, a: 0, gone: 0 };
	await fire("message_end", { message: said("read", "old") });
	assert.equal(row("old", () => redraws.old++).length, 1);
	row("a", () => redraws.a++);
	row("gone", () => redraws.gone++);
	add(said("read", "a", "b"));
	await fire("session_start");
	assert.equal(redraws.old, 1, "a row that did not change is drawn again");
	assert.ok(redraws.a > 0, "a row that pi drew before the start is drawn again");
	const [first, second, ...more] = row("a");
	assert.match(first, /read +why a/);
	assert.match(second, /read/);
	assert.deepEqual(more, [], "no row of the session before");
	assert.deepEqual(row("b"), [], "the first call draws the rows of its message");
	await fire("message_end", { message: said("read", "gone") });
	assert.equal(redraws.gone, 0, "a row of no call is forgotten");
});

test("terminal: compactRows is a copy of the user's extension", () => {
	const lines = (file: string) => {
		const [, body] = readFileSync(file, "utf8").split("function compactRows(pi: ExtensionAPI) {\n");
		const code = body.slice(0, body.indexOf("\n}\n")).split("\n").map((line) => line.trim());
		return code.filter((line) => !line.startsWith("//")).join("\n").split("pi.registerToolRenderer(")[0];
	};
	const ours = lines(FILE);
	assert.ok(ours.includes("setHiddenThinkingLabel"));
	assert.equal(ours, lines(join(EXT, "../../pi/.pi/agent/extensions/omp.ts")));
});
