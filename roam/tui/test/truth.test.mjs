// What the screen shows is what Roam has: chat, model, level, name, compaction. On the real server, with a second client.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { FooterComponent, initTheme } from "@earendil-works/pi-coding-agent";
import { createHost, obj, plugin } from "@earendil-works/pi-roam/v1";
import { CompatibleKind, ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { attach } from "../src/link.mjs";
import { clean } from "../src/mirror.mjs";
import { chat } from "./chat.mjs";
import { slowTool, startRoam, TREE } from "./fixture.ts";
import { openTerminal, until } from "./terminal.mjs";

let roam, link, peer, terminal, session;
const attached = async () => {
	link = await attach(roam);
	terminal = await openTerminal(link);
	session = terminal.session;
};
/** After another terminal used the same link: its changes come to `terminal` again. */
const mine = () => {
	link.onModels(() => terminal.agent.showModel());
	link.onName(() => terminal.agent.showName());
};
/** The footer of pi, as the user reads it. */
const FOOTER = { getGitBranch: () => null, getExtensionStatuses: () => new Map(), getAvailableProviderCount: () => 1 };
const footer = () => clean(new FooterComponent(session, FOOTER).render(110).join("\n"));
const sees = (text) => until(`the footer shows ${text}: ${footer()}`, () => footer().includes(text));
const model = (name, thinking) => ({ provider: peer.models()[0].provider, model: name, thinking });
const rows = () => terminal.sessionManager.getEntries().map((e) => e.message);
const chats = () => rows().filter((m) => m.role === "custom").map((m) => m.content);

before(async () => {
	initTheme("dark");
	roam = await startRoam(["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN"], { plugins: [TREE] });
	peer = await attach(roam);
	await chat(roam, peer.main(), "before the attach");
	await attached();
});
after(async () => {
	await terminal?.close();
	for (const one of [link, peer]) one?.close();
	await roam?.close();
});

test("chat: the messages show in the history and live, start no run, and Up does not offer them", async () => {
	const name = chats()[0]?.split(":")[0];
	assert.deepEqual(chats(), [`${name}: before the attach`]);
	await chat(roam, peer.main(), "live");
	await until("the live chat", () => chats().length === 2);
	assert.deepEqual(chats(), [`${name}: before the attach`, `${name}: live`]);
	const events = terminal.events.filter((e) => !/_changed$/.test(e.type)).map((e) => `${e.type} ${e.message?.role}`);
	assert.deepEqual(events, ["message_start custom"]);
	terminal.editor.handleInput("\x1b[A");
	assert.equal(terminal.typed(), "");
	await session.prompt("a prompt");
	assert.deepEqual(rows().map((m) => m.role), ["custom", "custom", "user", "assistant"]);
});
test("chat: a select of a chat message in /tree goes after it, and gives no text to the editor", async () => {
	const { id } = terminal.sessionManager.getEntries()[1];
	await until("the tree plugin", () => terminal.agent.hasTree);
	const result = await session.navigateTree(id, {});
	assert.deepEqual([result.cancelled, result.editorText], [false, undefined]);
	assert.equal(terminal.sessionManager.getLeafId(), id);
	assert.deepEqual((await peer.branch(link.main()).history()).map((e) => e.kind), ["pi.sessions.chat", "pi.sessions.chat"]);
});

test("footer: model, level and context window are Roam's, live, also when another client changes them", async () => {
	await sees("faux-1");
	const main = peer.branch(link.main());
	assert.match(footer(), /%\/128k /);
	assert.doesNotMatch(footer(), /thinking|faux-1 •/);
	const events = terminal.events.length;
	await main.setModel(model("faux-thinking", "xhigh"));
	await sees("faux-thinking • xhigh");
	// pi draws at this event
	assert.deepEqual([...new Set(terminal.events.slice(events).map((e) => e.type))], ["thinking_level_changed"]);
	await main.setModel(null);
	await sees("no-model");
	await main.setModel(model("faux-thinking", "off"));
	await sees("faux-thinking • thinking off");
	assert.deepEqual(terminal.notices, []);
	await session.prompt("with the other model");
	await sees("faux-thinking • thinking off");
});
test("footer: a model that Roam does not list, and no model", async () => {
	const models = {};
	const tell = (value) => models[link.main()](value);
	const branch = (key) => ({ ...link.branch(key), onModel: async (on) => void (models[key] = on) });
	const other = await openTerminal({ ...link, branch });
	const { state } = other.agent;
	const shown = async (id) => {
		await until(id, () => state.model.id === id);
		return [state.model.contextWindow, state.thinkingLevel];
	};
	assert.deepEqual(await shown("…"), [0, "off"]); // no value yet
	tell(model("gone\x1b[2J", "max"));
	assert.deepEqual(await shown("gone"), [0, "max"]);
	tell(null);
	assert.deepEqual(await shown("no-model"), [0, "off"]);
	mine();
	await other.close();
});
test("footer: after a /tree select, it shows the model of the new branch", async () => {
	await peer.branch(link.main()).setModel(model("faux-thinking", "low"));
	await sees("faux-thinking • low");
	const [first] = terminal.sessionManager.getEntries();
	await session.navigateTree(first.id, {});
	await sees("faux-thinking • low");
	await peer.branch(link.main()).setModel(model("faux-1", "off"));
	await sees("faux-1");
});
test("footer: a new attach shows Roam's model again", async () => {
	link.close();
	await link.closed;
	terminal.lose();
	link = await attach(roam);
	await peer.branch(link.main()).setModel(model("faux-thinking", "high"));
	await terminal.show(await terminal.read(link));
	session = terminal.session;
	await sees("faux-thinking • high");
	assert.match(footer(), /%\/128k /);
});

/** Enter with this text: the way of a command, through the editor. pi's own `onSubmit` must not get a command of Roam. */
const command = (text, who = terminal) => {
	who.editor.onSubmit = (own) => assert.fail(`pi got ${own}`);
	return who.editor.onSubmit(text);
};
/** Shift+Tab, Ctrl+L: pi's own handler must not run. */
const press = (key, who = terminal) => {
	who.editor.onAction(key, () => assert.fail(`pi got ${key}`));
	return who.editor.actionHandlers.get(key)();
};
/** The model of the active branch on Roam, read again by the second client: "model level". */
const onRoam = () => {
	return new Promise((resolve) => peer.branch(link.main()).onModel((v) => resolve(v && `${v.model} ${v.thinking}`)));
};
const got = (text) => until(`Roam has ${text}`, async () => (await onRoam()) === text);

test("/model: a list of Roam's models; a select sets it with the level of now", async () => {
	terminal.lists.length = 0;
	await command("/model");
	await until("the list", () => terminal.lists.length === 1);
	assert.deepEqual(terminal.lists[0].options, ["Faux: faux-1", "Faux: faux-thinking"]);
	assert.equal(await onRoam(), "faux-thinking high");
	terminal.user.choose = ([first]) => first;
	press("app.model.select");
	await got("faux-1 high");
	await sees("faux-1");
	assert.deepEqual(terminal.notices.filter((text) => /odel/.test(text)), []);
});
test("/model directly after the start: it waits for Roam's models, and says that there are none only after its answer", async () => {
	let told = false;
	const other = await openTerminal({ ...link, models: () => (told ? link.models() : []), allModels: () => (told ? link.allModels() : undefined) });
	const done = command("/model faux-1", other);
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.deepEqual(other.notices, []);
	told = true;
	await done;
	await got("faux-1 high");
	assert.deepEqual(other.notices, []);
	await command("/model thinking", other);
	await got("faux-thinking high");
	await other.close();
	const silent = await openTerminal({ ...link, limit: 100, models: () => [], allModels: () => undefined });
	await command("/model", silent);
	assert.deepEqual(silent.notices, ["Roam did not change the model: it did not tell its models"]);
	await silent.close();
	mine();
});
/** Each answer that the list of models needs: its member, and the params of its reference. */
const ANSWERS = [
	["complete", ({ agents }) => agents],
	["listed", ({ agents }) => agents],
	["list", ({ kind }) => kind === ModelProvider.name],
	["models", ({ thing }) => thing],
];
for (const [name, isIts] of ANSWERS)
	test(`the models are not told while Roam's answer "${name}" is on its way`, async (t) => {
		const proto = Object.getPrototypeOf(createHost({ onError() {} }));
		const { hold } = proto;
		const answer = Promise.withResolvers();
		let [held, come] = [0, false];
		t.mock.method(proto, "hold", function (type, params, ctx) {
			const ref = hold.call(this, type, params, ctx);
			const member = isIts(params) && ref[name];
			if (!member) return ref;
			held++;
			ref[name] = {
				watch: (ctx) => answer.promise.then(() => member.watch(ctx)),
				get value() {
					return come || name !== "complete" ? member.value : false;
				},
			};
			return ref;
		});
		const next = await attach(roam);
		t.after(() => next.close());
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.equal(held, 1);
		assert.equal(next.allModels(), undefined);
		come = true;
		answer.resolve();
		const all = await until("the models", () => next.allModels());
		assert.deepEqual(all.map((info) => info.model), ["faux-1", "faux-thinking"]);
	});
test("/model with a provider that Roam refuses here: the models of the others, without a wait", async () => {
	const wide = await startRoam(["ONE"]);
	const local = { baseUrl: "http://127.0.0.1:9/v1", apiKey: "false", api: "openai-completions", models: [{ id: "local-1" }] };
	writeFileSync(join(wide.dataDir, "models.json"), JSON.stringify({ providers: { "local-x": local } }));
	const { contract } = CompatibleKind;
	const names = async () => {
		const guest = await attach(wide);
		const all = await until("the answer", () => guest.allModels());
		guest.close();
		return all.map((info) => info.model).sort();
	};
	try {
		await until("both providers", async () => (await names()).length === 3);
		CompatibleKind.contract = plugin("pi.providers").thing("compatible", { implements: ModelProvider, version: 9, ticks: {}, input: obj({}) }).contract;
		assert.deepEqual(await names(), ["faux-1", "faux-thinking"]);
	} finally {
		CompatibleKind.contract = contract;
		await wide.close();
	}
});
test("/model on a server without a model, and for a person who does not see its provider: the notice", async (t) => {
	const bare = await startRoam();
	t.after(() => bare.close());
	for (const server of [bare, { ...roam, token: await roam.blind() }]) {
		const guest = await attach({ ...server, limit: 5000 });
		t.after(() => guest.close());
		const other = await openTerminal(guest);
		t.after(() => other.close());
		await command("/model", other);
		assert.deepEqual(other.notices, ["This Roam server does not show its models to you."]);
	}
});
test("/model <words>: 1 row left is set without a list; no row gives a notice", async () => {
	terminal.lists.length = 0;
	await command("/model THINK faux");
	await got("faux-thinking high");
	await sees("faux-thinking • high");
	await command("/model nothing like it");
	await until("the notice", () => terminal.notices.at(-1) === 'No model has "nothing like it".');
	assert.deepEqual(terminal.lists, []);
	await got("faux-thinking high");
});
test("/thinking: a list of the levels; a select sets it with the model of now", async () => {
	terminal.lists.length = 0;
	terminal.user.choose = (rows) => rows.at(-1);
	await command("/thinking");
	await got("faux-thinking max");
	assert.deepEqual(terminal.lists.map((list) => list.options), [["off", "minimal", "low", "medium", "high", "xhigh", "max"]]);
	await command("/thinking high"); // it is in 2 rows, but it is the whole of 1
	await got("faux-thinking high");
	assert.equal(terminal.lists.length, 1);
	await sees("faux-thinking • high");
});
test("Shift+Tab: the next level; 2 fast presses go 2 levels; after the last one comes the first", async () => {
	for (const level of ["max", "minimal", "medium"]) {
		press("app.thinking.cycle");
		press("app.thinking.cycle");
		await got(`faux-thinking ${level}`);
		await sees(`faux-thinking • ${level}`);
	}
});
test("Shift+Tab: 60 fast presses", async () => {
	await Promise.all(Array.from({ length: 60 }, () => press("app.thinking.cycle"))); // 7 levels: 8 rounds and 4 more
	await got("faux-thinking off");
	await sees("faux-thinking • thinking off");
	await command("/thinking medium");
	await got("faux-thinking medium");
});
test("levels of a model that does not think: a notice, and Roam is unchanged", async () => {
	await command("/model faux-1");
	await got("faux-1 medium");
	await sees("faux-1");
	for (const does of [() => press("app.thinking.cycle"), () => command("/thinking")]) {
		terminal.notices.length = 0;
		await does();
		await until("the notice", () => terminal.notices.length === 1);
		assert.deepEqual(terminal.notices, ["This model has no thinking levels."]);
	}
	assert.equal(await onRoam(), "faux-1 medium");
});
test("a refusal of Roam: the reason, and the footer is unchanged", async () => {
	const setModel = async () => Promise.reject(new Error("not offered"));
	const other = await openTerminal({ ...link, branch: (key) => ({ ...link.branch(key), setModel }) });
	await until("the model", () => other.agent.state.model.id === "faux-1");
	await command("/model thinking", other);
	await until("the notice", () => other.notices.length === 1);
	assert.deepEqual(other.notices, ["Roam did not change the model: not offered"]);
	assert.equal(other.agent.state.model.id, "faux-1");
	await other.close();
	mine();
});
test("a person without the right: each command and Shift+Tab are refused, and Roam is unchanged", async () => {
	const guest = await attach({ ...roam, token: (await roam.guest()).token });
	const other = await openTerminal(guest);
	const why = "you have no right to configure this session.";
	await command("/model thinking", other);
	await command("/thinking low", other);
	other.editor.onAction("app.thinking.cycle", () => assert.fail());
	other.editor.actionHandlers.get("app.thinking.cycle")();
	await command("/compact", other);
	await command("/name x", other);
	await until("the notices", () => other.notices.length === 5);
	const what = ["change the model", "change the thinking level", "change the thinking level", "compact the conversation", "rename this session"];
	assert.deepEqual(other.notices, what.map((text) => `You cannot ${text}: ${why}`));
	assert.equal(peer.name(), "Demo");
	assert.equal(await onRoam(), "faux-1 medium");
	await other.close();
	guest.close();
});
test("without a connection, a command says so", async () => {
	const other = await openTerminal({ ...link, isOpen: () => false });
	await command("/model", other);
	assert.deepEqual(other.notices, ["No connection to Roam."]);
	await other.close();
	mine();
});
/** Starts a move to the first entry, and types the command before the move is done. `onModel`: how the model of a branch comes. */
async function inMove(text, onModel) {
	const sent = [];
	const branch = (key) => {
		const real = link.branch(key);
		const setModel = (model) => sent.push(key) && real.setModel(model);
		return { ...real, setModel, onModel: (on) => onModel(key, real, on) };
	};
	const old = link.main();
	const other = await openTerminal({ ...link, branch });
	await until("the start", () => other.agent.hasTree && other.agent.state.model.id === "faux-1");
	const moved = other.session.navigateTree(other.sessionManager.getEntries()[0].id, {});
	const done = command(text, other);
	assert.equal((await moved).cancelled, false);
	assert.notEqual(link.main(), old);
	return { other, old, sent, done };
}
/** The model of a branch that another move made comes 300 ms late. */
const late = (first) => async (key, real, on) => {
	if (key !== first) await new Promise((resolve) => setTimeout(resolve, 300));
	return real.onModel(on);
};
test("a command during a move: it goes to the new branch, with the level of that branch", async () => {
	await session.prompt("before the move");
	for (const [text, want] of [["/model thinking", "faux-thinking high"], ["/thinking low", "faux-thinking low"]]) {
		await peer.branch(link.main()).setModel(model("faux-1", "high"));
		await got("faux-1 high");
		const { other, sent, done } = await inMove(text, late(link.main()));
		await done;
		if (text.startsWith("/model")) assert.equal(await onRoam(), want);
		else assert.deepEqual([other.notices, sent], [["This model has no thinking levels."], []]);
		await other.session.prompt("after the move"); // or the next move makes no new branch
		await other.close();
	}
});
test("a command during a move, and the model of the branch does not come: a notice, and Roam is unchanged", async () => {
	const first = link.main();
	const never = async (key, real, on) => (key === first ? real.onModel(on) : undefined);
	const { other, sent, done } = await inMove("/model thinking", never);
	const before = await onRoam();
	await done;
	assert.deepEqual(other.notices, ["Roam did not change the model: it did not tell the model of this branch"]);
	assert.deepEqual([sent, await onRoam()], [[], before]);
	await other.session.prompt("after the 3rd move");
	await other.close();
});
test("a command, and the connection ends before the answer: after the new attach, a notice says so", async () => {
	const branch = (key) => ({ ...link.branch(key), setModel: () => new Promise(() => {}) });
	const other = await openTerminal({ ...link, branch });
	await until("the model", () => other.agent.state.model.id === "faux-1");
	const done = command("/model thinking", other);
	await new Promise(setImmediate);
	other.lose();
	await done;
	await other.show(await other.read(link));
	assert.equal(other.notices.at(-1), "The connection ended before Roam answered. Look if it did change the model.");
	await other.close();
	link.close();
	await link.closed;
	await terminal.close(); // it did not follow the moves
	await attached();
});

test("a branch without a model: /model takes the level medium", async () => {
	await peer.branch(link.main()).setModel(null);
	await sees("no-model");
	await command("/model thinking");
	await got("faux-thinking medium");
	await sees("faux-thinking • medium");
});
/** A branch whose first change of the model meets a faster client: the value of that client comes, and ours never. */
test("Shift+Tab and a faster client: the next press starts from the value of that client, at once", async () => {
	const tells = [];
	const sent = [];
	const branch = (key) => ({
		...link.branch(key),
		onModel: async (on) => {
			tells.push(on);
			on(model("faux-thinking", "off"));
		},
		setModel: async (value) => {
			sent.push(value.thinking);
			if (sent.length === 1) tells[0](model("faux-thinking", "high"));
		},
	});
	const other = await openTerminal({ ...link, branch });
	await until("the model", () => other.agent.state.model.id === "faux-thinking");
	const start = Date.now();
	press("app.thinking.cycle", other);
	press("app.thinking.cycle", other);
	await until("2 changes", () => sent.length === 2);
	assert.deepEqual(sent, ["minimal", "xhigh"]);
	assert.ok(Date.now() - start < 500, `${Date.now() - start} ms`);
	await other.close();
	mine();
});

test("/name: the footer shows Roam's name, live; /name alone tells it", async () => {
	await sees("• Demo");
	await command("/name  My\n new\x1b[2J name ");
	await until("the name on Roam", () => peer.name() === "My new name");
	await sees("• My new name");
	const events = terminal.events.length;
	await peer.rename("Other\x1b[2J\nname");
	await sees("• Other name");
	// pi draws at this event
	await until("the event for pi", () => terminal.events.slice(events).some((e) => e.type === "session_info_changed"));
	terminal.notices.length = 0;
	await command("/name");
	assert.deepEqual(terminal.notices, ["Session name: Other name"]);
	await command(`/name ${"x".repeat(201)}`);
	assert.match(terminal.notices.at(-1), /^Roam did not rename this session: .*200 characters/);
	assert.match(footer(), /• Other name/);
});

const START = "Roam compacts the conversation.";
const END = "Roam compacted the conversation. The model now gets a summary of the older messages.";
const compactions = async () => (await peer.branch(link.main()).history()).filter((e) => e.kind === "pi.compaction").length;
test("/compact with nothing to cut: the refusal of Roam", async () => {
	terminal.notices.length = 0;
	await command("/compact");
	await new Promise((r) => setTimeout(r, 700)); // longer than the silence about a compaction of this terminal
	assert.deepEqual(terminal.notices, ["Roam did not compact the conversation: sessions: nothing to compact yet"]);
	assert.equal(await compactions(), 0);
});
test("/compact refused at once, without a view of it: the next compaction of another person has its notice", async () => {
	terminal.notices.length = 0;
	const branch = link.branch(link.main());
	const { compact } = branch;
	branch.compact = async () => {
		throw new Error("no");
	};
	await command("/compact");
	branch.compact = compact;
	let view;
	await branch.onView((v) => (view = v));
	const see = (compactions) => terminal.agent.see(link.main(), { ...view, docs: { ...view.docs, "pi.live": { compactions } } });
	see([{ taskId: 98, trigger: "manual" }]);
	await until("the notice", () => terminal.notices.length === 2);
	assert.deepEqual(terminal.notices, ["Roam did not compact the conversation: no", START]);
	see([]);
	await until("the end", () => terminal.notices.length === 3);
});
test("/compact that takes time: a notice of its start, and of its end after a Stop", async () => {
	terminal.notices.length = 0;
	const { promise, resolve } = Promise.withResolvers();
	const branch = link.branch(link.main());
	const { compact } = branch;
	branch.compact = () => promise;
	const done = command("/compact");
	let view;
	await peer.branch(link.main()).onView((value) => (view = value));
	await until("the view", () => view);
	const see = (compactions) => terminal.agent.see(link.main(), { ...view, docs: { ...view.docs, "pi.live": { compactions } } });
	see([{ taskId: 900, trigger: "manual" }]);
	await until("the start", () => terminal.notices.length > 0);
	see([]);
	resolve();
	await done;
	branch.compact = compact;
	await until("the end", () => terminal.notices.length > 1);
	assert.deepEqual(terminal.notices, [START, "A compaction on Roam ended without a summary."]);
});
test("/compact, and a compaction of another client: 2 notices, and the history stays", async () => {
	for (const text of ["a", `long ${"y ".repeat(60000)}`, "b", "c"]) await session.prompt(text);
	const before = rows().length;
	terminal.notices.length = 0;
	await command("/compact only the names");
	await until("the end", () => terminal.notices.includes(END));
	assert.deepEqual([terminal.notices.at(-1), await compactions()], [END, 1]);
	assert.equal(rows().length, before);

	for (const text of [`long ${"y ".repeat(60000)}`, "d", "e"]) await session.prompt(text);
	terminal.notices.length = 0;
	await peer.branch(link.main()).compact();
	await until("the end", () => terminal.notices.includes(END));
	assert.deepEqual([terminal.notices, await compactions()], [[START, END], 2]);
	assert.equal(session.isStreaming, false);
});
test("a new attach: the name of now, and no notice of an old compaction", async () => {
	link.close();
	await link.closed;
	terminal.lose();
	await peer.rename("After the cut");
	link = await attach(roam);
	terminal.notices.length = 0;
	await terminal.show(await terminal.read(link));
	session = terminal.session;
	await sees("• After the cut");
	assert.deepEqual(terminal.notices, ["Connected again."]);
});
test("a compaction in a run: its entry comes later than its end, and the notice waits for it. A new attach does not take it for a message", async (test) => {
	const own = await startRoam(["ONE", "TWO", slowTool, "FOUR"]);
	const [a, b] = [await attach(own), await attach(own)];
	const t = await openTerminal(a);
	test.after(async () => {
		await t.close();
		for (const one of [a, b]) one.close();
		await own.close();
	});
	for (const text of ["a", `long ${"y ".repeat(60000)}`]) await t.session.prompt(text);
	const run = t.session.prompt("slow");
	await until("the tool", () => t.agent.state.pendingToolCalls.size > 0);
	await b.compact();
	const second = await openTerminal(b);
	await until("the start", () => t.notices.length > 0);
	assert.deepEqual([t.notices, second.notices], [[START], []]);
	await second.close();
	await b.abort();
	await run; // Roam keeps the summary in its queue, but nothing runs
	assert.deepEqual([t.session.isStreaming, t.notices], [false, [START]]);
	void t.session.prompt("next");
	await until("the end", () => t.notices.length > 1);
	assert.deepEqual(t.notices, [START, END]);
});
