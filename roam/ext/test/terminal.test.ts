// The rows and the step list of `omp` in the terminal, with `--extension`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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
const tmux = (...args: string[]) => spawnSync(TMUX as string, ["-L", "piroam-ext", "-f", "/dev/null", ...args], { encoding: "utf8" }).stdout;

test("terminal: 1 row for each call, and the list of the branch above the input", { skip: !TMUX && "no tmux" }, async (t) => {
	const todo = (args: object) => callAnswer("todo", { i: "Keep the list", ...args });
	const x = await open(
		[todo({ op: "init", items: ["Read it", "Fix it", "Test it"] }), "MADE", todo({ op: "done", task: "Read it" }), slowTool, "END"],
		[EXT, TREE],
	);
	const screen = () => tmux("capture-pane", "-p", "-t", "ext");
	const see = (text: string | RegExp) =>
		until(`${text} on the screen:\n${screen()}`, () => (typeof text === "string" ? screen().includes(text) : text.test(screen())));
	t.after(async () => {
		tmux("kill-session", "-t", "ext");
		await x.close();
	});
	const { url, session, token } = x.roam;
	const command = `exec '${process.execPath}' --disable-warning=ExperimentalWarning '${PROGRAM}' --url ${url} --session ${session} --extension '${FILE}'`;
	tmux("new-session", "-d", "-s", "ext", "-x", "110", "-y", "50", "-e", `PI_ROAM_TOKEN=${token}`, "-e", "TERM=xterm-256color", command);
	await see(/\d%/);

	await x.say("make a list"); // another client
	await see("MADE");
	await see(/✓ todo +Keep the list/);
	await see("TODO 0/3");
	assert.ok(!screen().includes('"items"'), screen());

	await (await x.branch()).submit("mark it", "followUp", crypto.randomUUID());
	await see("TODO 1/3"); // in the run
	assert.ok(screen().includes("☑ Read it"));
	tmux("send-keys", "-t", "ext", "Escape");
	await see("MADE");
	await until("the stop", async () => (await x.results()).length === 3);

	tmux("send-keys", "-t", "ext", "/tree", "Enter");
	await see("Session Tree");
	tmux("send-keys", "-t", "ext", "MADE", "Enter");
	await see("TODO 0/3");

	tmux("send-keys", "-t", "ext", "/todo", "Enter");
	await until("the list goes", () => !screen().includes("TODO"));
});

test("terminal: the list follows the order of the calls, not of the results", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "roam-ext-pi-"));
	t.after(() => rmSync(dir, { recursive: true }));
	const { extensions, errors } = await discoverAndLoadExtensions([FILE], dir, dir);
	assert.deepEqual(errors, []);
	const [extension] = extensions;
	assert.deepEqual([...extension.tools.keys()], [], "the tool is on Roam");

	// biome-ignore lint/suspicious/noExplicitAny: a stand-in for pi's screen
	let widget: any;
	const entries: object[] = [];
	const ui = {
		setHiddenThinkingLabel() {},
		setWidget: (_key: string, make: (...args: unknown[]) => unknown) => {
			widget = make({ requestRender() {} }, { fg: (_: string, text: string) => text, bold: (text: string) => text, strikethrough: (text: string) => text });
		},
	};
	const ctx = { hasUI: true, ui, sessionManager: { getBranch: () => entries, getEntries: () => entries } };
	const fire = async (type: string, more: object = {}) => {
		for (const handler of extension.handlers.get(type) ?? []) await handler({ type, ...more } as never, ctx as never);
	};
	const call = (id: string) => ({ type: "toolCall", id, name: "todo", arguments: {} });
	const said = (...ids: string[]) => ({ role: "assistant", content: ids.map(call), timestamp: 1 });
	const result = (toolCallId: string, task: string, more: object = {}) => {
		const phases = [{ name: "Tasks", tasks: [{ content: task, status: "pending" }] }];
		return { role: "toolResult", toolCallId, toolName: "todo", content: [], details: { op: "init", phases }, isError: false, timestamp: 1, ...more };
	};
	const arrives = async (message: object) => {
		await fire("message_end", { message });
		entries.push({ type: "message", id: String(entries.length), message });
	};
	const list = () => widget.render(80).join("\n");
	await fire("session_start");
	assert.equal(list(), "");
	await arrives(said("a", "b"));
	await arrives(result("b", "NEW"));
	assert.match(list(), /NEW/);
	await arrives(result("a", "OLD"));
	assert.match(list(), /NEW/);
	await arrives({ ...result("c", "OTHER"), toolName: "bash" });
	await arrives(result("d", "BAD", { isError: true }));
	assert.match(list(), /NEW/);
	await fire("session_start");
	assert.match(list(), /NEW/);
	entries.length = 0;
	await fire("session_tree");
	assert.equal(list(), "");
});
