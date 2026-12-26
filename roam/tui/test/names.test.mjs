// `@` and `/skill:`: names of Roam's files and skills, as mentions. Never a name of this machine.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as v1 from "@earendil-works/pi-roam/v1";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { partsOf, roamNames } from "../src/mentions.mjs";
import { attach } from "../src/link.mjs";
import { NAMES } from "../src/names.mjs";
import { requestsOf, slowTool } from "./fixture.ts";
import { open as openLive } from "./live.mjs";
import { until } from "./terminal.mjs";

const skill = (name, more = "") => ({ [`.agents/skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: says ${name}\n${more}---\nBODY OF ${name}` });
const FILES = { "README.md": "the readme words", "sub/reader.txt": "x", "my notes.txt": "the notes", ...skill("reader-skill", "disable-model-invocation: true\n") };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(t, script = ["ONE", "TWO", "THREE"], options) {
	const s = await openLive(t, script, { files: FILES, ...options });
	writeFileSync(join(s.dir, "rea-local.txt"), "a file of this machine");
	const keys = (text) => {
		for (const key of text) s.editor.handleInput(key);
	};
	/** What the open list shows; undefined without a list. */
	const list = () => (s.editor.isShowingAutocomplete() ? s.editor.render(100).join("\n") : undefined);
	const listed = (text) => until(`a list with ${text}`, () => list()?.includes(text));
	/** Types a text and takes the first row of the list. */
	const pick = async (text, row) => {
		keys(text);
		await listed(row);
		s.editor.handleInput("\t");
		assert.equal(list(), undefined);
	};
	/** Enter in the real editor. */
	const enter = () => {
		let done;
		s.editor.onSubmit = (text) => (done = s.session.prompt(text));
		const text = s.editor.getExpandedText().trim();
		s.type("");
		s.editor.onSubmit(text);
		return done;
	};
	const mentions = async () => (await s.peer.history()).flatMap((entry) => entry.data?.mentions ?? []);
	return Object.assign(s, { keys, list, listed, pick, press: enter, mentions });
}
const subjectOf = (s, path) => ({ machine: s.roam.machine, path: join(s.roam.folder, path) });

test("the text at the selected names: the longest name, only the whole name", () => {
	const [a, my, ab, src, notes] = ["a.md", "my", "a.md.bak", "src/", "my notes.txt"].map((label) => ({ label }));
	const all = [a, my, ab, src, notes];
	for (const [text, parts] of [
		["see @a.md now", ["see ", a, " now"]],
		["@a.md.bak", [ab]],
		["@a.md.", [a, "."]],
		["(@a.md), @src/ @src/x", ["(", a, "), ", src, " @src/x"]],
		["@my notes.txt\n@a.md", [notes, "\n", a]],
		["@my own", [my, " own"]],
		["x@a.md @a.mdx @a.md/b @A.md a.md", ["x@a.md @a.mdx @a.md/b @A.md a.md"]],
		["@a.md @a.md", [a, " ", a]],
	])
		assert.deepEqual(partsOf(text, all), parts, text);
	assert.deepEqual(partsOf("@a.md", []), ["@a.md"]);
	assert.deepEqual(partsOf("@a+b(1).md", [{ label: "a+b(1).md" }]), [{ label: "a+b(1).md" }]);
});

test("the lists of the editor: the commands of pi, the names of Roam, and never a local file", async () => {
	const [toPi, toRoam] = [[], []];
	const item = { value: "a", label: "a" };
	const own = { getSuggestions: async (...args) => (toPi.push(args), { items: [item], prefix: "" }), applyCompletion: (...args) => args };
	const provider = roamNames(own, { ask: async (query) => (toRoam.push(query), [item]), take: (item) => item.isNew });
	const ask = (text, force = false, line = 0) => provider.getSuggestions([...Array(line).fill("x"), text], line, text.length, { force });
	for (const [text, query] of [["@", ""], ["@/", "/"], ["@~/", "~/"], ['@"/a b', "/a b"], ["see @/etc", "/etc"], ["/name @/", "/"], ["(@a", "a"]])
		for (const [force, line] of [[false, 0], [true, 0], [false, 1]]) {
			assert.deepEqual(await ask(text, force, line), { items: [item], prefix: text.slice(text.indexOf("@")) }, text);
			assert.equal(toRoam.pop(), query, text);
		}
	for (const text of ["./", "see /et", "", "word", "a@b", "@a now"])
		for (const [force, line] of [[false, 0], [true, 0], [true, 1]]) assert.equal(await ask(text, force, line), null, text);
	assert.equal(await ask("/name /et", true), null);
	assert.deepEqual([toPi, toRoam], [[], []]);
	for (const text of ["/", "/mod", "  /mod", "/model gp"]) assert.ok(await ask(text), text);
	assert.ok(await ask("/mod", false, 1));
	assert.ok(await provider.getSuggestions(["/mod @/"], 0, 4, {})); // the text after the cursor does not count
	assert.equal(toPi.length, 6);
	const complete = (item) => provider.applyCompletion(["@a"], 0, 2, item, "@a");
	assert.deepEqual(complete(item), { lines: ["@a"], cursorLine: 0, cursorCol: 2 }); // a list of an old screen
	assert.deepEqual(complete({ isNew: true }), [["@a"], 0, 2, { isNew: true }, "@a"]);
});

test("@ lists Roam's files and skills, and never a file of this machine", async (t) => {
	const s = await open(t);
	s.keys("see @rea");
	await s.listed("README.md");
	for (const name of ["sub/reader.txt", "reader-skill"]) assert.ok(s.list().includes(name), s.list());
	assert.equal(s.list().includes("local"), false);
	for (const text of ["@/", "@~/", '@"/', `@${s.dir}/rea`, "./"]) {
		s.type("");
		s.keys(text);
		await pause(300);
		assert.equal((s.list() ?? "").includes("local"), false, text);
	}
	assert.deepEqual(s.notices, []);
});

test("a selected file goes as a mention: the model gets its text, another client reads it", async (t) => {
	const s = await open(t);
	await s.pick("see @READ", "README.md");
	s.keys("and @my");
	await s.listed("my notes.txt");
	s.editor.handleInput("\t");
	s.keys("now");
	assert.equal(s.editor.getText(), "see @README.md and @my notes.txt now");
	await s.press();
	const sent = (await s.mentions()).map(({ type, subject, label, outcome }) => ({ type, subject, label, outcome }));
	const of = (label) => ({ type: "pi.files.file", subject: subjectOf(s, label), label, outcome: "expanded" });
	assert.deepEqual(sent, [of("README.md"), of("my notes.txt")]);
	assert.match(requestsOf(s.roam).at(-1), /the readme words/);
	assert.deepEqual([await s.onRoam(), s.shown()], [["see @README.md and @my notes.txt now"], ["see @README.md and @my notes.txt now"]]);
	s.type("@README.md typed by hand"); // the names go with their text
	await s.press();
	assert.equal((await s.mentions()).length, 2);
	assert.deepEqual(s.notices, []);
});

test("a changed name is plain words; a skill and a folder are names too", async (t) => {
	const s = await open(t);
	await s.pick("@READ", "README.md");
	s.type("@README.mdx");
	await s.press();
	assert.deepEqual(await s.mentions(), []);
	await s.pick("use @reader-s", "reader-skill");
	await s.pick("in @su", "sub/");
	assert.equal(s.editor.getText(), "use @reader-skill in @sub/");
	await s.press();
	const sent = (await s.mentions()).map(({ subject, outcome }) => [subject, outcome]);
	assert.deepEqual(sent, [[{ name: "reader-skill" }, "expanded"], [subjectOf(s, "sub"), "expanded"]]);
	assert.match(requestsOf(s.roam).at(-1), /BODY OF reader-skill/);
});

test("each of 150 skills has its name in the list", async (t) => {
	const files = Object.assign({}, ...Array.from({ length: 150 }, (_, n) => skill(`many-${n}`)));
	const s = await open(t, ["ONE"], { files });
	for (const n of [0, 75, 149]) {
		s.type("");
		s.keys(`@many-${n}`);
		await s.listed(`many-${n}`);
	}
});

test("a slow answer for an old text shows no list, and does not hold back the next one", async (t) => {
	const s = await open(t);
	const { names } = s.live.link;
	const slow = Promise.withResolvers();
	s.live.link.names = (query) => (query === "R" ? slow.promise.then(() => names(query)) : names(query));
	s.keys("@R");
	await pause(200);
	s.keys("EADM");
	await s.listed("README.md");
	const before = s.list();
	slow.resolve();
	await pause(300);
	assert.equal(s.list(), before);
	assert.equal(before.includes("reader.txt"), false);
});

for (const [what, leave] of [
	["/new", (s) => s.enter("/new")],
	["a loss", (s) => (s.proxy.cut(), s.again())],
])
	test(`${what} with an open or a late list: no list, and no name of the old screen`, async (t) => {
		const s = await open(t);
		s.keys("@READ");
		await s.listed("README.md");
		const [editor, link] = [s.editor, s.live.link];
		const gone = leave(s);
		await until("the end of the old link", () => !link.isOpen() || s.live.link !== link);
		if (what === "a loss") await until("the end of the list", () => !editor.isShowingAutocomplete());
		editor.handleInput("\t"); // the old list
		assert.equal(editor.isShowingAutocomplete(), false);
		assert.equal(editor.getText(), "@READ");
		await gone;
		assert.equal(s.list(), undefined);
		const late = Promise.withResolvers();
		s.live.link.names = () => late.promise.then(() => [{ label: "OLD", mention: {} }]);
		s.type("");
		s.keys("@O");
		await pause(200);
		s.proxy.cut();
		await until("the loss", () => !s.agent.connected);
		late.resolve();
		await pause(300);
		assert.equal(s.list(), undefined);
	});

test("a list of the old session, used when the new one is there: its name does not go", async (t) => {
	const s = await open(t);
	s.keys("@READ");
	await s.listed("README.md");
	const [editor, agent] = [s.editor, s.agent];
	const gone = s.enter("/new");
	while (s.agent === agent || s.agent.shut) await pause(0);
	assert.ok(editor.isShowingAutocomplete());
	editor.handleInput("\t");
	await gone;
	s.type("see @README.md");
	await s.press();
	assert.deepEqual(await s.saidIn(s.at()), ["see @README.md"]);
	assert.doesNotMatch(requestsOf(s.roam).at(-1), /the readme words/);
});

test("a selected name does not go to another session; after a loss it stays", async (t) => {
	const s = await open(t);
	await s.pick("see @READ", "README.md");
	s.proxy.cut();
	await s.again();
	await s.press();
	assert.equal((await s.mentions()).length, 1);
	await s.pick("see @READ", "README.md");
	const draft = s.editor.getText();
	await s.enter("/new");
	s.type(draft);
	const notice = "The names after @ in the editor are plain words now: they are of the other session.";
	assert.equal(s.count(notice), 1, s.notices.join("\n"));
	await s.press();
	const { requests } = s.roam;
	assert.doesNotMatch(requestsOf({ requests }).at(-1), /the readme words/);
});

test("an Enter that pi gives to the next session: the text comes back, its names do not", async (t) => {
	const s = await open(t);
	await s.pick("see @READ", "README.md");
	const text = s.editor.getText().trim();
	s.editor.onSubmit = () => {}; // pi holds it
	s.editor.onSubmit(text);
	s.type("");
	await s.enter("/new");
	await s.session.prompt(text);
	await until("the text", () => s.typed() === text);
	s.type(text);
	await s.press();
	assert.deepEqual([await s.saidIn(s.at()), await s.onRoam()], [[text], []]);
	assert.doesNotMatch(requestsOf(s.roam).at(-1), /the readme words/);
});

test("the skills of a link: undefined until Roam looked in the folder", async (t) => {
	const files = Object.assign({}, ...Array.from({ length: 400 }, (_, n) => skill(`many-${n}`)));
	const seen = new Set();
	const opened = async (link) => {
		for (const end = Date.now() + 3000; Date.now() < end; await pause(0)) seen.add(link.skills()?.length);
	};
	await open(t, ["ONE"], { files, opened });
	assert.deepEqual([...seen].filter((count) => count !== undefined), [400]);
});

test("a text without an answer comes back with its names, and the second Enter sends them", async (t) => {
	const s = await open(t);
	await s.pick("see @READ", "README.md");
	const branch = s.live.link.branch(s.live.link.main());
	branch.submit = () => new Promise(() => {});
	void s.press();
	await until("the send", () => s.unsent().length === 1);
	assert.deepEqual(s.unsent(), ["see @README.md"]);
	s.proxy.cut();
	await s.again();
	assert.equal(s.typed(), "see @README.md");
	await s.press();
	assert.deepEqual(await s.mentions(), []);
	assert.equal(s.typed(), "see @README.md");
	await s.press();
	assert.equal((await s.mentions()).length, 1);
});

test("Alt+Enter in a run sends the names; a text of an extension has none", async (t) => {
	let api;
	const s = await open(t, [slowTool, "TWO"], { factories: [(pi) => void (api = pi)] });
	void s.session.prompt("slow");
	await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
	await s.pick("see @READ", "README.md");
	api.sendUserMessage("mine @README.md", { deliverAs: "followUp" });
	await until("the first in the queue", () => s.inbox() === 1);
	const text = s.editor.getExpandedText();
	s.type("");
	void s.session.prompt(text, { streamingBehavior: "followUp" }); // pi's handleFollowUp
	await until("the queue", () => s.inbox() === 2);
	const [of, own] = s.queue().map(({ entry }) => (entry.data.mentions ?? []).length);
	assert.deepEqual([of, own], [0, 1]);
	await s.peer.abort();
});

/** What Roam tells of its skills comes to the terminal at `free`. */
function lateSkills() {
	let isFree = false;
	const opened = (link) => {
		const { skills } = link;
		link.skills = () => (isFree ? skills() : undefined);
	};
	return { opened, free: () => (isFree = true) };
}
test("/skill: with a name of Roam sends the skill, also before the list is here; another name starts no run", async (t) => {
	const late = lateSkills();
	const s = await open(t, ["ONE", "TWO", "THREE"], late);
	s.type("/skill:reader-skill the text");
	const sent = s.press();
	await pause(200);
	assert.deepEqual([await s.onRoam(), s.notices], [[], []]);
	late.free();
	await sent;
	assert.deepEqual(await s.onRoam(), ["@reader-skill the text"]);
	assert.deepEqual((await s.mentions()).map(({ type, outcome }) => [type, outcome]), [["pi.prompt.skill", "expanded"]]);
	s.type("/skill:nope the text");
	await s.press();
	assert.equal(s.typed(), "/skill:nope the text");
	assert.equal(s.count('Not sent: Roam has no skill "nope". Type @ for the names.'), 1, s.notices.join("\n"));
	assert.equal((await s.onRoam()).length, 1);
});
for (const isFree of [false, true])
	test(`/new while a /skill: waits, the skills come ${isFree ? "in the change" : "never"}: the text is in the editor 1 time, without its names`, async (t) => {
		const late = lateSkills();
		const s = await open(t, ["ONE", "TWO"], late);
		await s.pick("/skill:reader-skill see @READ", "README.md");
		const text = s.editor.getText().trim();
		const sent = s.press();
		await pause(100); // it waits
		const done = s.enter("/new");
		if (isFree) late.free();
		await Promise.all([sent, done]);
		await until("the text", () => s.typed() !== "");
		assert.deepEqual([s.typed(), s.unsent(), await s.onRoam()], [text, [], []]);
		s.type("see @README.md");
		await s.press();
		assert.deepEqual(await s.saidIn(s.at()), ["see @README.md"]);
		assert.doesNotMatch(requestsOf(s.roam).at(-1), /the readme words/);
	});
test("in a run, a text typed after a /skill: that waits goes after it", async (t) => {
	const late = lateSkills();
	const s = await open(t, [slowTool, "TWO"], late);
	void s.session.prompt("slow");
	await until("the tool", () => s.agent.state.pendingToolCalls.size > 0 && s.unsent().length === 0);
	const sent = [];
	const branch = s.live.link.branch(s.live.link.main());
	const { submit } = branch;
	branch.submit = (parts, ...more) => (sent.push(parts.at(-1).label ?? parts.at(-1)), submit(parts, ...more));
	for (const text of ["/skill:reader-skill", "typed after it"]) void s.enter(text);
	await pause(300);
	assert.deepEqual(sent, []);
	late.free();
	await until("the queue", () => s.inbox() === 2);
	assert.deepEqual(sent, ["reader-skill", "typed after it"]);
	await s.peer.abort();
});

test("after an update of Roam: 1 notice for each name that it does not know, and no text is lost", async (t) => {
	const old = { ...NAMES };
	t.after(() => Object.assign(NAMES, old));
	const { obj, str } = v1;
	NAMES.SkillsList = v1.plugin("pi.prompt").remote("skills-list", { version: 2, params: { workspace: str(), machine: str(), folder: str() }, hostAddress: () => v1.Server(), state: { status: str(), skills: v1.listOf(obj({ name: str() })) } });
	const s = await open(t);
	await s.pick("see @READ", "README.md");
	assert.equal(s.count("This Roam server does not show its skills to pi-roam."), 1, s.notices.join("\n"));
	s.type("/skill:reader-skill");
	await s.press();
	assert.equal(s.typed(), "/skill:reader-skill");
	assert.deepEqual(await s.onRoam(), []);
	assert.equal(s.notices.length, 2, s.notices.join("\n"));

	NAMES.FileMention = defineMentionType("pi.files.gone", obj({ machine: str(), path: str() }));
	s.type("");
	await s.pick("one @READ", "README.md");
	await s.press();
	assert.deepEqual(await s.onRoam(), ["one @README.md"]);
	assert.equal(s.count('The model did not get "@README.md": failed.'), 1, s.notices.join("\n"));

	NAMES.FileMention = old.FileMention;
	const { names } = s.live.link;
	s.live.link.names = async (query) => {
		const all = await names(query);
		return all.map(({ mention, ...item }) => ({ ...item, mention: { ...mention, subject: { where: "x" } } }));
	};
	s.notices.length = 0;
	await s.pick("two @READ", "README.md");
	await s.press();
	assert.deepEqual([await s.onRoam(), s.typed()], [["one @README.md"], "two @README.md"]);
	assert.equal(s.notices.length, 1);
	assert.match(s.notices[0], /Roam did not confirm it/);
});
