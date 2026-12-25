// Extensions of pi in this terminal (`--extension`). The 2 files are the user's own, unchanged.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RoamEditor } from "../src/deny.mjs";
import { AgentConversation, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { Tree } from "../../tree/contract.ts";
import { slowTool, startRoam, TREE } from "./fixture.ts";
import { open } from "./live.mjs";
import { select, until } from "./terminal.mjs";

const own = (name) => fileURLToPath(new URL(`../../../pi/.pi/agent/extensions/${name}`, import.meta.url));
const [FOOTER, TMUX] = [own("footer.ts"), own("tmux-attention.ts")];
const KEPT = "pi-roam keeps its editor. An extension shows less.";
const DROPPED = "A text of an extension did not go to Roam: ";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The states that tmux-attention.ts gives to its script. */
function tmux(t) {
	const dir = mkdtempSync(join(tmpdir(), "roam-tmux-"));
	const file = join(dir, "states");
	writeFileSync(join(dir, "bin"), `#!/bin/sh\necho "$3" >>${file}\n`, { mode: 0o755 });
	Object.assign(process.env, { TMUX_PANE: "%1", PI_TMUX_BIN: join(dir, "bin") });
	t.after(() => {
		delete process.env.TMUX_PANE;
		delete process.env.PI_TMUX_BIN;
		rmSync(dir, { recursive: true, maxRetries: 10 }); // the last call of the script can still write
	});
	const states = () => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);
	return Object.assign(states, { are: (...want) => until(`the states ${want}, not ${states()}`, () => states().join() === want.join()) });
}
/** An extension that notes the events of a run. */
const recorder = (events) => (api) => {
	for (const name of ["agent_start", "agent_end", "agent_settled", "session_start", "session_shutdown"])
		api.on(name, (event) => void events.push(event.aborted ? `${name} aborted` : name));
};

test("footer.ts: Roam's model, level and context; pi-roam's editor stays; nothing of this machine", async (t) => {
	const s = await open(t, ["ONE", "TWO"], { extensions: [FOOTER] });
	await s.session.prompt("first");
	await s.enter("/model faux-thinking");
	await s.enter("/thinking high");
	await until("the level", () => s.agent.state.thinkingLevel === "high");
	const look = () => {
		assert.match(s.footer, /faux-thinking/);
		assert.match(s.footer, /high/);
		const { tokens, contextWindow } = s.session.getContextUsage();
		assert.ok(tokens > 0 && contextWindow === s.live.link.models().find((m) => m.model === "faux-thinking").contextWindow);
		assert.match(s.footer, /\d%/);
		for (const local of ["local-branch", s.dir, homedir(), "work", "no-model"]) assert.ok(!s.footer.includes(local), local);
		assert.ok(s.editor instanceof RoamEditor);
	};
	look();
	s.proxy.cut();
	await s.again();
	await until("the level", () => s.agent.state.thinkingLevel === "high");
	look();
	assert.equal(s.count(KEPT), 1);
});

test("footer.ts: a refused command and an unconfirmed text, as without it", async (t) => {
	const s = await open(t, ["ONE"], { extensions: [FOOTER] });
	await s.enter("/settings");
	assert.equal(s.notices.at(-1), "Not in pi-roam yet: /settings");
	s.proxy.down = false; // the answers do not come
	void s.enter("said 1 time");
	await until("the text on Roam", async () => (await s.onRoam()).length === 1);
	s.proxy.cut();
	await s.again();
	assert.equal(s.typed(), "said 1 time");
	await s.enter("said 1 time");
	assert.match(s.notices.at(-1), /^Not sent: Roam did not confirm 1 messages/);
	assert.deepEqual(await s.onRoam(), ["said 1 time"]);
});

test("tmux-attention.ts: an own run and a run of another client give running and 1 done", async (t) => {
	const states = tmux(t);
	const s = await open(t, ["ONE", "TWO"], { extensions: [TMUX] });
	await states.are("start");
	await s.session.prompt("mine");
	await states.are("start", "running", "done");
	await s.send("of another client");
	await states.are("start", "running", "done", "running", "done");
	await s.runtime.dispose();
	await states.are("start", "running", "done", "running", "done", "exit");
});

for (const [whose, begin] of [["own", (s) => void s.session.prompt("slow")], ["another client's", (s) => s.send("slow")]]) {
	test(`a loss in ${whose} run: no event, and no done before the end on Roam`, async (t) => {
		const states = tmux(t);
		const events = [];
		const s = await open(t, [slowTool, "TWO"], { extensions: [TMUX], factories: [recorder(events)] });
		await begin(s);
		await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
		await states.are("start", "running");
		s.proxy.refuse = true;
		s.proxy.cut();
		await s.lost();
		await pause(300);
		assert.deepEqual([states().at(-1), events], ["running", ["session_start", "agent_start"]]);
		s.proxy.refuse = false;
		await s.again();
		await states.are("start", "running", "exit", "start", "running");
		await pause(300);
		assert.equal(events.at(-1), "agent_start");
		await s.peer.abort();
		await states.are("start", "running", "exit", "start", "running", "done");
		assert.deepEqual(events.slice(2), ["session_shutdown", "session_start", "agent_start", "agent_end", "agent_settled aborted"]);
	});
	test(`${whose} run that ends in a loss: done comes after the new attach`, async (t) => {
		const states = tmux(t);
		const s = await open(t, [slowTool, "TWO"], { extensions: [TMUX] });
		await begin(s);
		await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
		s.proxy.refuse = true;
		s.proxy.cut();
		await s.lost();
		await s.peer.abort();
		await until("the stop", () => !s.running());
		await pause(200);
		assert.equal(states().at(-1), "running");
		s.proxy.refuse = false;
		await states.are("start", "running", "exit", "start", "running", "done");
		assert.equal(s.agent.state.isStreaming, false);
	});
}

test("a slow handler of agent_settled: the start of the next run does not come before it", async (t) => {
	const events = [];
	const slow = (api) => api.on("agent_settled", () => pause(400));
	const s = await open(t, ["ONE", slowTool], { factories: [slow, recorder(events)] });
	const first = s.session.prompt("first");
	await until("the end", () => events.includes("agent_end"));
	await s.send("slow");
	await first;
	await until("the 2nd run", () => events.filter((name) => name === "agent_start").length === 2);
	await pause(500);
	assert.deepEqual(events, ["session_start", "agent_start", "agent_end", "agent_settled", "agent_start"]);
	await s.peer.abort();
});

test("the 2 files, with false API keys: each connect goes to Roam, and no model call", async (t) => {
	tmux(t);
	const names = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"];
	for (const name of names) process.env[name] = "sk-false";
	const to = [];
	const { connect } = Socket.prototype;
	Socket.prototype.connect = function (...args) {
		const [{ host, port, path }] = [args[0]].flat();
		to.push(path ?? `${host}:${port}`);
		return connect.apply(this, args);
	};
	t.after(() => {
		Socket.prototype.connect = connect;
		for (const name of names) delete process.env[name];
	});
	const s = await open(t, ["ONE"], { extensions: [FOOTER, TMUX] });
	await s.session.prompt("first");
	s.proxy.cut();
	await s.again();
	await s.session.prompt("second");
	assert.deepEqual([...new Set(to)].sort(), [new URL(s.roam.url).host, new URL(s.proxy.url).host].sort());
	assert.equal(s.blockedCalls(), 0);
});

/** An extension that sends the number of its load for all time. */
const sender = () => {
	let loads = 0;
	return (api) => {
		const text = `x${++loads}`;
		api.on("session_start", () => {
			const timer = setInterval(() => {
				try {
					api.sendUserMessage(text, { deliverAs: "followUp" });
				} catch {} // pi: this extension is of an old session
			}, 50);
			timer.unref();
		});
	};
};
test("an extension that never stops, and /new: no session gets a text that is not for it", async (t) => {
	const s = await open(t, ["ONE"], { factories: [sender()] });
	await until("a text", async () => (await s.onRoam()).includes("x1"));
	const main = s.live.link.branch(s.live.link.main());
	const { submit } = main;
	let sent = 0;
	main.submit = (...text) => (sent++, submit(...text));
	// Each text waits some milliseconds for its answer, and /new does not go before that.
	while (s.at() === s.roam.session) {
		const work = s.enter("/new");
		const before = sent;
		await work;
		if (s.at() !== s.roam.session) assert.equal(sent, before, "the old session got a text in the change");
	}
	const old = (await s.onRoam()).length;
	await until("a text", async () => (await s.saidIn(s.at())).length > 2);
	assert.equal((await s.onRoam()).length, old);
	assert.deepEqual([...new Set(await s.saidIn(s.at()))], ["x2"]);
	assert.equal(s.typed(), "");
});
test("a text of an extension in a change or a loss: dropped with 1 notice, and not in the editor", async (t) => {
	let api;
	const s = await open(t, ["ONE"], { factories: [(own) => void (api = own)] });
	const old = api;
	const done = s.enter("/new");
	for (let n = 0; n < 3; n++) api.sendUserMessage("lost");
	await done;
	assert.throws(() => old.sendUserMessage("lost"), /stale/);
	assert.deepEqual([s.count(`${DROPPED}The session changes now.`), s.typed(), s.shown()], [1, "", []]);
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost();
	for (let n = 0; n < 3; n++) api.sendUserMessage("lost");
	await pause(50);
	assert.equal(s.count(`${DROPPED}No connection to Roam.`), 1);
	s.proxy.refuse = false;
	await s.again();
	assert.equal(s.typed(), "");
	api.sendUserMessage("goes");
	await until("the text", async () => (await s.saidIn(s.at())).join() === "goes");
});
for (const [what, fail] of [
	["a loss", async (s, answer) => {
		s.proxy.cut();
		await s.lost();
		answer.reject(new Error("the link closed"));
		await s.again();
	}],
	["an error of Roam", async (s, answer) => answer.reject(new Error("a crash"))],
])
	test(`a text of an extension without an answer, then ${what}: 1 notice, and the editor has only what the person typed`, async (t) => {
		let api;
		const s = await open(t, ["ONE", "TWO"], { factories: [(own) => void (api = own)] });
		const branch = s.live.link.branch(s.live.link.main());
		const answer = Promise.withResolvers();
		branch.submit = () => answer.promise;
		for (let n = 0; n < 2; n++) api.sendUserMessage("of the extension");
		void s.session.prompt("typed");
		await until("the send", () => s.unsent().length > 0);
		await pause(50);
		assert.deepEqual(s.unsent(), ["typed"]);
		await fail(s, answer);
		await until("the text", () => s.typed() !== "");
		const why = "Roam did not confirm a text of an extension. It can be in the session.";
		assert.deepEqual([s.typed(), s.count(why)], ["typed", 1]);
		assert.ok(s.notices.indexOf(why) > s.notices.indexOf("Connected again."), "a new screen clears the notices before it");
	});
test("a text of an extension without an answer does not hold /new", async (t) => {
	let api;
	const s = await open(t, ["ONE"], { factories: [(own) => void (api = own)] });
	s.live.link.branch(s.live.link.main()).submit = () => new Promise(() => {});
	api.sendUserMessage("of the extension");
	await pause(50);
	await s.enter("/new");
	assert.notEqual(s.at(), s.roam.session);
});
test("the same reason 2 times, with a good text of the extension between: 2 notices", async (t) => {
	let api;
	const s = await open(t, ["ONE"], { factories: [(own) => void (api = own)] });
	const inChange = async () => {
		const done = s.enter("/resume");
		for (let n = 0; n < 2; n++) api.sendUserMessage("lost");
		await done; // there is no other session
	};
	await inChange();
	api.sendUserMessage("goes");
	await until("the text", async () => (await s.onRoam()).join() === "goes");
	await inChange();
	assert.equal(s.count(`${DROPPED}The session changes now.`), 2);
});
test("a text of an extension that waits in pi while the change starts: dropped too", async (t) => {
	let api;
	const wait = Promise.withResolvers();
	const slow = (own) => {
		api = own;
		own.on("input", () => wait.promise);
	};
	const s = await open(t, ["ONE"], { factories: [slow] });
	api.sendUserMessage("early");
	const mine = s.session.prompt("mine");
	await pause(50);
	const done = s.enter("/new");
	wait.resolve();
	await Promise.all([mine, done]);
	assert.deepEqual([s.typed(), await s.onRoam(), await s.saidIn(s.at())], ["mine", [], []]);
});
test("what an extension may not do: a message of its own, an entry, a picture; Roam gets nothing", async (t) => {
	let api;
	const s = await open(t, [slowTool], { factories: [(own) => void (api = own)] });
	const all = () => {
		for (const options of [undefined, { triggerTurn: true }, { deliverAs: "steer" }]) api.sendMessage({ customType: "x", content: "local", display: true }, options);
		api.appendEntry("x", {});
		api.sendUserMessage([{ type: "text", text: "look" }, { type: "image", data: "", mimeType: "image/png" }]);
	};
	const leaf = s.sessionManager.getLeafId();
	all();
	await pause(50);
	assert.deepEqual([s.sessionManager.getLeafId(), s.session.messages.length, await s.onRoam()], [leaf, 0, []]);
	const refused = ["message of an extension", "entry of an extension", "image of an extension"].map((what) => `Not in pi-roam yet: ${what}`);
	assert.deepEqual(s.notices, refused);
	void s.session.prompt("slow");
	await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
	all();
	await pause(50);
	assert.deepEqual([s.inbox(), await s.onRoam()], [0, ["slow"]]);
	await s.peer.abort();
});
test("an extension that forbids a new session: the attach after a loss comes", async (t) => {
	const s = await open(t, ["ONE"], { factories: [(api) => api.on("session_before_switch", () => ({ cancel: true }))] });
	const { session } = s;
	s.proxy.cut();
	await s.again();
	assert.notEqual(s.session, session);
	await s.session.prompt("goes on");
	assert.deepEqual(await s.onRoam(), ["goes on"]);
});

test("an extension that forbids a move in the tree: the screen follows Roam", async (t) => {
	const forbid = (api) => api.on("session_before_tree", () => ({ cancel: true }));
	const s = await open(t, ["ONE", "TWO"], { factories: [forbid], plugins: [TREE] });
	for (const text of ["first", "second"]) await s.session.prompt(text);
	await until("the tree", () => s.agent.hasTree);
	const { id } = s.sessionManager.getEntries().find((e) => e.message?.role === "assistant");
	assert.deepEqual([(await select(s.session, id)).cancelled, s.shown()], [false, ["first"]]);
});

const bin = fileURLToPath(new URL("../bin/pi-roam-tui.mjs", import.meta.url));
test("--extension with a file that does not load: exit 1, the error on stderr, no screen", async () => {
	const roam = await startRoam(["ONE"]);
	const dir = mkdtempSync(join(tmpdir(), "roam-ext-"));
	const broken = join(dir, "broken.ts");
	writeFileSync(broken, "export default 1;\n");
	for (const file of [join(dir, "missing.ts"), broken]) {
		const args = [bin, "--url", roam.url, "--session", roam.session, "--extension", TMUX, "--extension", file];
		const child = spawn(process.execPath, args, { env: { ...process.env, PI_ROAM_TOKEN: roam.token } });
		const out = { stdout: "", stderr: "" };
		for (const name of ["stdout", "stderr"]) child[name].on("data", (data) => (out[name] += data));
		const code = await new Promise((resolve) => child.on("close", resolve));
		assert.deepEqual([code, out.stdout], [1, ""]);
		assert.ok(out.stderr.includes(file), out.stderr);
	}
	rmSync(dir, { recursive: true });
	await roam.close();
});

test("an extension holds the remote of its own plugin, and none of Roam: its calls would go around the guards of a send", async (t) => {
	let hold;
	const s = await open(t, [], { plugins: [TREE], factories: [(api) => api.events.emit("pi-roam:hold", (give) => (hold = give))] });
	const held = hold(Tree);
	await until("the remote", () => held.state.value.kind === "live");
	held.release();
	for (const own of [AgentConversation, SessionControl]) assert.throws(() => hold(own), /^Error: An extension cannot hold pi\.sessions\./);
	assert.ok(s.live.link.isOpen());
});
