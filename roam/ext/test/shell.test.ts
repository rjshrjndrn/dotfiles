// `!command` in the terminal: it runs where the agent works, 1 time, and the model sees the output as in pi.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { attach } from "../../tui/src/link.mjs";
import { startProxy } from "../../tui/test/proxy.mjs";
import { requestsOf, slowTool } from "../../tui/test/fixture.ts";
import { openTerminal } from "../../tui/test/terminal.mjs";
import { Shell } from "../contract.ts";
import { shell as worker } from "../src/shell.ts";
import shell from "../terminal/shell.ts";
import { copyOfExt, EXT, open, textOf, until } from "./open.ts";
import { hostOf, PROVE, secretsOf, sha } from "./secrets.ts";

const V = "hunter2-FAKE-9f8e7d6c5b4a";
const PART = fileURLToPath(new URL("../terminal/shell.ts", import.meta.url));
const main = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
const { bashExecutionToText } = await import(new URL("./core/messages.js", `file://${main}`).href);

// biome-ignore-start lint/suspicious/noExplicitAny: a test client that reads Roam's values as plain data
type Options = { script?: any[]; role?: "viewer" | "participant"; plugins?: string[]; parts?: string[]; proxied?: boolean };
async function start(t: TestContext, { script = ["ONE", "TWO"], role, plugins = [EXT], parts = [PART], proxied }: Options = {}) {
	const x = await open(script, plugins);
	const proxy: any = proxied && (await startProxy(x.roam.url));
	const dir = mkdtempSync(join(tmpdir(), "roam-shell-"));
	const token = role ? await x.roam.tokenOf(role) : x.roam.token;
	const closers: (() => unknown)[] = [];
	t.after(async () => {
		for (const close of closers) await close();
		proxy?.close();
		await x.close();
		rmSync(dir, { recursive: true });
	});
	/** A terminal, with what pi's screen does with a text: `box` is its bash box. */
	const screen = async () => {
		const link: any = await attach({ url: proxy ? proxy.url : x.roam.url, session: x.roam.session, token } as any);
		const terminal: any = await openTerminal(link, [], parts as never[]);
		closers.push(async () => (link.close(), await terminal.close()));
		const box = { text: "", result: undefined as any, error: undefined as string | undefined };
		const prompts: string[] = [];
		const run = async (typed: string) => {
			const text = typed.trim();
			const excludeFromContext = text.startsWith("!!");
			const command = text.slice(excludeFromContext ? 2 : 1).trim();
			if (!text) return;
			if (!text.startsWith("!") || !command) return void prompts.push(text);
			Object.assign(box, { text: "", result: undefined, error: undefined });
			const { session } = terminal;
			try {
				const found = await session.extensionRunner.emitUserBash({ type: "user_bash", command, excludeFromContext, cwd: "" });
				box.result = await session.executeBash(command, (chunk: string) => (box.text += chunk), { excludeFromContext, operations: found?.operations });
			} catch (error) {
				box.error = (error as Error).message;
			}
		};
		/** Enter on a text, until the command ends. */
		const enter = async (text: string) => {
			let done: Promise<void> | undefined;
			terminal.editor.onSubmit = (own: string) => (done = run(own));
			terminal.editor.onSubmit(text);
			await done;
			return box;
		};
		/** Real keys, with a draw after each one, but no wait. It ends with the last command. */
		const press = async (...keys: string[]) => {
			const all: Promise<void>[] = [];
			terminal.editor.onSubmit = (own: string) => void all.push(run(own));
			for (const key of keys) {
				terminal.editor.handleInput(key);
				terminal.typed();
			}
			await Promise.all(all);
		};
		const esc = () => {
			terminal.editor.onEscape = () => void terminal.session.abort();
			terminal.editor.onEscape();
		};
		return { ...terminal, get session() { return terminal.session; }, link, box, prompts, enter, press, esc, typed: terminal.typed };
	};
	const shells = async () => (await x.history()).filter(({ kind }) => kind === "roamtui.ext.shell");
	/** The last request, without the note of acm. */
	const last = () => (JSON.parse(requestsOf(x.roam).at(-1) as string) as any[]).filter((m) => !textOf(m).startsWith("<acm-context>"));
	return { ...x, dir, proxy, screen, shells, last };
}
/** How many times a command ran: it adds a line to the file. */
const runs = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").length : 0);

test("!command: the output comes live, in 1 entry of the person, and in the next request with the words of pi", async (t) => {
	const x = await start(t);
	const s = await x.screen();
	let first = "";
	const done = s.enter("!echo A; sleep 0.7; echo B >&2; exit 3");
	await until("the live output", () => (first = s.box.text));
	assert.equal(first, "A\n");
	assert.equal(s.box.result, undefined);
	await done;
	assert.equal(s.box.text, "A\nB\n");
	assert.deepEqual([s.box.result.exitCode, s.box.result.cancelled, s.box.result.truncated], [3, false, false]);
	await s.enter("!true");
	assert.deepEqual([s.box.text, s.box.result.exitCode], ["", 0]);
	await x.say("next");
	const [one, two, ...more] = await x.shells();
	assert.equal(more.length, 0);
	const asked = x.last().filter((m) => m.role === "user").map(textOf);
	const words = [one, two].map(({ data }) => bashExecutionToText(data));
	assert.deepEqual(asked.slice(0, 2), words);
	assert.match(words[0], /^Ran `echo A; sleep 0.7; echo B >&2; exit 3`\n```\nA\nB\n+```\n\nCommand exited with code 3$/);
	const { data } = (await x.history()).find(({ kind }) => kind === "pi.harness.input");
	assert.equal(one.data.person, data.author.person);
	assert.deepEqual(s.prompts, []);
});

test("!!command: the model does not see it, the session keeps it", async (t) => {
	const x = await start(t);
	const s = await x.screen();
	await s.enter("!!echo HIDDEN");
	assert.equal(s.box.text, "HIDDEN\n");
	await x.say("next");
	const [entry] = await x.shells();
	assert.equal(entry.data.output, "HIDDEN\n");
	assert.ok(!JSON.stringify(x.last()).includes("HIDDEN"));
	assert.doesNotMatch(x.log(), /fail/i);
});

test("!command runs in the folder of the agent, and a quiet long one ends", async (t) => {
	const x = await start(t, { script: [callAnswer("bash", { command: "pwd" }), "ONE"] });
	const s = await x.screen();
	await s.enter("!pwd; sleep 2; echo END"); // the test server stops an idle worker after 0.3 s
	await x.say("go");
	assert.equal(s.box.text, `${textOf((await x.results())[0]).trim()}\nEND\n`);
});

test("!command without a right, a plugin or its part: a reason, no run, and no message for the model", async (t) => {
	const cases: [Options, RegExp][] = [
		[{ role: "viewer" }, /no right/],
		[{ role: "participant" }, /no right/],
		[{ plugins: [] }, /did not answer/],
		[{ parts: [] }, /--extension/],
	];
	for (const [options, why] of cases) {
		const x = await start(t, options);
		const s = await x.screen();
		await s.enter(`!echo X >> ${x.dir}/ran`);
		assert.match([s.box.error, ...s.notices].join("\n"), why);
		assert.equal(runs(`${x.dir}/ran`), 0);
		assert.deepEqual(s.prompts, []);
		assert.deepEqual(await x.history(), []);
	}
});

test("pi's own way for a command is closed: it would run on this machine", async (t) => {
	const x = await start(t);
	const { session } = await x.screen();
	const local = { exec: async () => assert.fail("it ran") };
	for (const options of [undefined, {}, { operations: local }]) await assert.rejects(session.executeBash(`echo X >> ${x.dir}/ran`, () => {}, options), /--extension/);
	assert.equal(runs(`${x.dir}/ran`), 0);
});

test("!command in a run: the entry waits for the tool, and Esc stops only the command", async (t) => {
	const x = await start(t, { script: [callAnswer("spike_slow", { ms: 6000 }), "ONE", slowTool, "TWO"] });
	const s = await x.screen();
	const run = x.say("go");
	await until("the run", () => s.session.isStreaming && s.agent.state.pendingToolCalls.size > 0);
	await s.enter("!echo FAST");
	const slow = s.enter(`!echo START; sleep 30; echo X >> ${x.dir}/ran`);
	await until("the start", () => s.box.text);
	assert.ok(s.session.isBashRunning);
	s.esc();
	await slow;
	assert.deepEqual([s.box.text, s.box.result.cancelled, s.session.isBashRunning], ["START\n", true, false]);
	s.esc(); // the person did not see the end yet
	assert.match(s.notices.at(-1), /ended just now/);
	await run;
	const kinds = (await x.history()).map(({ kind }) => kind);
	assert.deepEqual(kinds.slice(-4), ["pi.tool-result", "roamtui.ext.shell", "roamtui.ext.shell", "pi.assistant"]);
	const roles = x.last().map((m) => m.role);
	assert.deepEqual(roles, ["system", "user", "assistant", "toolResult", "user", "user"]);
	assert.match(textOf(x.last().at(-1)), /START[^]*\(command cancelled\)$/);
	void x.say("again").catch(() => {});
	await until("the 2nd run", () => s.session.isStreaming && s.agent.state.pendingToolCalls.size > 0);
	s.esc();
	await until("the stop of the run", () => !s.session.isStreaming);
	assert.equal(runs(`${x.dir}/ran`), 0);
});

test("!command: a secret is only in the command; a lost one blocks it", async (t) => {
	const x = await start(t);
	const s = await x.screen();
	const secrets = await secretsOf(x.roam);
	t.after(secrets.close);
	await secrets.put("K", V);
	await s.enter(`!${PROVE}; for c in $(echo $SEC_K | fold -w5); do printf %s "$c"; sleep 0.1; done`);
	assert.equal(s.box.text, `${sha(V)}\n[sec:K]`);
	const worker = x.worker();
	await x.say("next");
	assert.ok(!JSON.stringify([await x.history(), x.last(), s.box, s.notices]).includes(V));
	process.kill(x.worker() ?? worker);
	await until("the end of the worker", () => !x.alive(x.worker()));
	await s.enter(`!echo "$SEC_K" >> ${x.dir}/ran`);
	assert.match(s.box.error ?? "", /secret K lost: \/cc K/);
	assert.equal(runs(`${x.dir}/ran`), 0);
	assert.equal((await x.shells()).length, 1);
});

test("!command with the value of a secret in its text: the command gets it, and no entry, request or other screen has it", async (t) => {
	const x = await start(t);
	const [s, other] = [await x.screen(), await x.screen()];
	const secrets = await secretsOf(x.roam);
	t.after(secrets.close);
	await secrets.put("K", V);
	await s.enter(`!printf %s '${V}' | sha256sum | cut -c1-16; echo ${V}`);
	assert.equal(s.box.text, `${sha(V)}\n[sec:K]\n`);
	await s.enter(`!!: ${V}`);
	await s.enter(`!ls /none/${V}`);
	await x.say("next");
	const shells = await x.shells();
	assert.deepEqual(shells.map(({ data }) => data.command), ["printf %s '[sec:K]' | sha256sum | cut -c1-16; echo [sec:K]", ": [sec:K]", "ls /none/[sec:K]"]);
	await until("the other screen", () => JSON.stringify(other.events).includes("ls /none/[sec:K]"));
	const again = await x.screen();
	const seen = [await x.history(), x.last(), other.events, other.session.messages, again.session.messages, s.box, s.notices, x.log()];
	assert.deepEqual(seen.map((part) => JSON.stringify(part).includes(V)), seen.map(() => false));
	assert.match(JSON.stringify(x.last()), /Ran `printf %s '\[sec:K\]'/);
});

test("!command: a raw call without the right does not run: the server refuses it, not only the client", async (t) => {
	const x = await start(t);
	/** A client that holds the remote. `sent` and `got`: its frames. */
	const client = async (token: string) => {
		const { host, socket } = await hostOf(x.roam, token);
		t.after(() => socket.close());
		const [sent, got] = [[] as Buffer[], [] as string[]];
		const send = socket.send.bind(socket) as (...own: any[]) => void;
		socket.send = ((...own: any[]) => (sent.push(Buffer.from(own[0])), send(...own))) as never;
		socket.on("message", (data) => got.push(Buffer.from(data as ArrayBuffer).toString("latin1")));
		const held: any = host.hold(Shell, { session: x.roam.session } as never, BACKGROUND_CONTEXT);
		await until("the remote", () => held.state.value.kind === "live");
		return { held, send, sent, got };
	};
	const call = { command: `echo X >> ${x.dir}/ran`, id: "raw", hidden: false };
	const owner = await client(x.roam.token);
	owner.sent.length = 0;
	await owner.held.run(call, BACKGROUND_CONTEXT);
	const frame = owner.sent.find((own) => own.includes("echo X"));
	assert.ok(frame);
	const replay = async (token: string) => {
		const { send, got } = await client(token);
		got.length = 0;
		send(frame);
		await until("the answer", () => /"error"|exitCode/.test(got.join()));
		return got.join();
	};
	/** A new client: Roam ends the objects of all clients of this worker when it gets such a frame. */
	const count = async () => (await (await x.on(x.roam.session)).history()).filter(({ kind }) => kind === "roamtui.ext.shell").length;
	for (const role of ["viewer", "participant"] as const) {
		assert.match(await replay(await x.roam.tokenOf(role)), /"error"/, role);
		assert.deepEqual([runs(`${x.dir}/ran`), await count()], [1, 1]);
	}
	assert.match(await replay(x.roam.token), /exitCode/); // the same frame with the right
	assert.deepEqual([runs(`${x.dir}/ran`), await count()], [2, 2]);
});

test("!command: 2 fast Enters give 1 run", async (t) => {
	const x = await start(t);
	const s = await x.screen();
	const typed = [...`!echo X >> ${x.dir}/ran; sleep 0.5`];
	await s.press(...typed, "\r", "\r");
	assert.equal(runs(`${x.dir}/ran`), 1);
	await s.press(...typed, "\r", ...typed, "\r"); // the same command again, while the first one runs
	assert.match(s.box.error ?? "", /Another command runs/);
	assert.deepEqual([runs(`${x.dir}/ran`), (await x.shells()).length, s.prompts], [2, 2, []]);
});

test("!command: very long and binary output", async (t) => {
	const x = await start(t);
	const s = await x.screen();
	await s.enter("!seq 1 100000");
	const { output, truncated } = s.box.result;
	assert.ok(truncated && output.length <= 50 * 1024 && output.split("\n").length <= 2001);
	assert.ok(output.endsWith("99999\n100000\n") && s.box.text.endsWith(output));
	await s.enter("!head -c 150000 /dev/zero | tr '\\0' x");
	assert.deepEqual([s.box.result.output.length, s.box.result.truncated], [50 * 1024, true]);
	await s.enter(String.raw`!printf 'a\000\033[31mred\033[0m\377 \xe2\x82\xac'; printf '\033]0;title\007b'`);
	assert.equal(s.box.text, "ared\ufffd €b");
	await x.say("next");
	const texts = x.last().filter((m) => m.role === "user").map(textOf);
	assert.match(texts[0], /Output truncated/);
	assert.ok(Buffer.byteLength(texts[0]) < 52 * 1024);
	assert.ok(texts[2].includes("ared\ufffd €b"));
});

test("!command: a lost connection stops it, tells it, and does not run it again", async (t) => {
	const x = await start(t, { proxied: true });
	const s = await x.screen();
	const done = s.enter(`!echo X >> ${x.dir}/ran; echo START; sleep 3; echo Y >> ${x.dir}/ran`);
	await until("the start", () => s.box.text);
	x.proxy.cut();
	await done;
	assert.match(s.box.error ?? "", /not known|did not run it again/);
	await until("the entry", async () => (await x.shells()).length === 1);
	assert.equal((await x.shells())[0].data.cancelled, true);
	await new Promise((resolve) => setTimeout(resolve, 3500));
	assert.equal(runs(`${x.dir}/ran`), 1);
	const again = await x.screen();
	const [message] = again.session.messages;
	assert.deepEqual([message.role, message.output], ["bashExecution", "START\n"]);
});

test("!command with output all the time: the entry is there after a lost connection", async (t) => {
	const x = await start(t, { proxied: true });
	const s = await x.screen();
	const done = s.enter("!trap 'echo LATE; exit' TERM; while :; do echo X; sleep 0.01; done");
	await until("the start", () => s.box.text);
	x.proxy.cut();
	await done;
	await until("the entry", async () => (await x.shells()).length === 1);
	assert.equal((await x.shells())[0].data.cancelled, true);
});

test("!command: it waits until Roam has the settings of the session", async () => {
	let isReady = false;
	const found = { ready: async () => void (isReady = true), location: async () => assert.ok(isReady, "too early") };
	const run = worker(async () => ({ found, durable: {}, main: "m" }) as never, undefined, () => {});
	await assert.rejects(run({ command: "ls", id: "x", hidden: false }, BACKGROUND_CONTEXT), /no folder where a command can run/);
});

test("!command: the worker stops during it: a reason, and no second run", async (t) => {
	const x = await start(t);
	const s = await x.screen();
	await x.say("hello");
	const done = s.enter(`!echo X >> ${x.dir}/ran; echo START; sleep 30`);
	await until("the start", () => s.box.text);
	const worker = x.worker();
	process.kill(worker, "SIGKILL");
	await done;
	await until("the end of the worker", () => !x.alive(worker));
	assert.match(s.box.error ?? "", /not known/);
	const again = await x.screen(); // the link of `x` was to the old worker
	await again.session.prompt("next");
	assert.match(JSON.stringify(again.session.messages.at(-1)), /TWO/);
	assert.equal(runs(`${x.dir}/ran`), 1);
	const roles = again.sessionManager.getEntries().map((entry: any) => entry.message.role);
	assert.deepEqual(roles, ["user", "assistant", "user", "assistant"]);
});

test("!command with 2 terminals: the other one shows it 1 time, its own shows no second one, and no run starts", async (t) => {
	const x = await start(t);
	const [a, b] = [await x.screen(), await x.screen()];
	const customs = (s: typeof a) => s.events.filter(({ type, message }: any) => type === "message_start" && message.role === "custom").map(({ message }: any) => message.content);
	await a.enter("!echo SHARED");
	await until("the other screen", () => customs(b).length > 0);
	assert.match(customs(b).join(), /!echo SHARED[^]*SHARED/);
	await x.say("next"); // an event after it, thus all is drawn
	await until("the answer", () => a.session.messages.length > 0 && JSON.stringify(a.events).includes("ONE"));
	assert.equal(customs(b).length, 1);
	assert.deepEqual(customs(a), []);
	for (const s of [a, b]) {
		const [entry] = s.sessionManager.getEntries();
		assert.equal(entry.message.role, "bashExecution");
	}
	assert.equal(a.events.filter(({ type }: any) => type === "agent_start").length, 1);
});

test("!command: each terminal gets only its own output, and Roam's answer repairs what did not come live", async (t) => {
	const x = await start(t);
	const [a, b] = [await x.screen(), await x.screen()];
	await Promise.all([a.enter("!for i in 1 2 3; do echo A$i; sleep 0.3; done"), b.enter("!for i in 1 2 3; do echo B$i; sleep 0.3; done")]);
	assert.deepEqual([a.box.text, b.box.text], ["A1\nA2\nA3\n", "B1\nB2\nB3\n"]);

	// A held remote that loses live output, as Roam can.
	const shown = async (live: string[], output: string) => {
		let [text, take, handler] = ["", (_: unknown) => {}, undefined as any];
		const granted = new Set(["configure"]);
		const state = { value: { kind: "live" }, watch: async () => ({ start() {}, stop() {} }) };
		const run = async ({ id }: { id: string }) => {
			for (const own of [{ id: "of another command", text: "X" }, ...live.map((text) => ({ id, text }))]) take({ value: own });
			return { output, truncated: false, exitCode: 0 };
		};
		const held = { granted, state, run, output: { on: async (listener: typeof take) => ((take = listener), { stop() {} }) }, release() {} };
		shell({ on: (_: string, own: any) => (handler = own), events: { emit: (_: string, give: any) => give(() => held) } } as never);
		await handler({ command: "c", excludeFromContext: false }).operations.exec("c", "", { onData: (own: string) => (text += own) });
		return text;
	};
	assert.equal(await shown(["a", "b"], "ab"), "ab");
	assert.equal(await shown(["a"], "ab"), "ab");
	assert.equal(await shown([], "ab"), "ab");
	assert.equal(await shown(["long ", "a", "b"], "ab"), "long ab"); // the answer has only the end
	assert.equal(await shown(["a", "c"], "abc"), "ac\n[Some live output did not come. The output from Roam:]\nabc");
});

test("!command with a secret, when `sec` did not start: blocked, and others run", async (t) => {
	const { plugin, agent } = copyOfExt(t);
	rmSync(join(agent, "sec-lib"), { recursive: true });
	const x = await start(t, { plugins: [plugin] });
	const s = await x.screen();
	await s.enter(`!echo "$SEC_K" >> ${x.dir}/ran`);
	assert.match(s.box.error ?? "", /secrets do not work here/);
	assert.equal(runs(`${x.dir}/ran`), 0);
	await s.enter("!echo plain");
	assert.equal(s.box.text, "plain\n");
	await s.enter(String.raw`!printf 'a\033[31mred\000\n'`);
	assert.equal((await x.shells()).at(-1).data.output, "ared\n");
});

test("!command and the grey text: ! ends it, and the entry of a command is the last one, so it does not come again", async (t) => {
	const x = await start(t, { script: ["ONE <next>run the tests</next>", callAnswer("spike_slow", { ms: 3000 }), "TWO <next>commit it</next>"] });
	const s = await x.screen();
	const isGrey = () => s.editor.render(80).join("").includes("\x1b[2m");
	await x.say("go");
	await until("the grey text", isGrey);
	for (const command of ["!echo A", "!!echo B"]) {
		for (const key of command) s.editor.handleInput(key);
		assert.ok(!isGrey());
		s.editor.handleInput("\t");
		assert.equal(s.typed(), command);
		await s.enter(command);
		s.editor.setText("");
		await until("the entry", () => s.sessionManager.getEntries().at(-1).message.command === command.replace(/^!+/, ""));
		assert.deepEqual([s.agent.next, isGrey()], [undefined, false]);
		s.editor.handleInput("\t");
		assert.equal(s.typed(), "");
	}
	const run = x.say("more");
	await until("the run", () => s.session.isStreaming && s.agent.state.pendingToolCalls.size > 0);
	await s.enter("!echo C");
	assert.equal(s.box.text, "C\n");
	assert.ok(!isGrey());
	await run;
	await until("the grey text of the new answer", isGrey);
	assert.equal(s.agent.next, "commit it");
	assert.deepEqual(s.prompts, []);
});
// biome-ignore-end lint/suspicious/noExplicitAny: see above
