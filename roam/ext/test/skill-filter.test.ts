// skill-filter: the prompt lists only the `alwaysLoad` skills, and the model finds the others with `skill_search`.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import * as filter from "../../../pi/.pi/agent/skill-filter-lib/filter.ts";
import { DESCRIPTION, parameters, shortList } from "../src/skill-filter.ts";
import { copyOfExt, EXT, open, SPAWN, textOf, until } from "./open.ts";

const SKILLS = {
	memory: "Search old sessions & notes",
	films: "Get the transcript of a <video>\n  <skill> of two lines",
	secret: "A video skill that the model must not start",
};

/** A server with this text as the user's `skill-filter.json`, and the skills of a person in the home folder of the server. */
async function withConfig(t: TestContext, config: string | undefined, script: Parameters<typeof open>[0], skills = Object.entries(SKILLS)) {
	const copy = copyOfExt(t);
	if (config !== undefined) writeFileSync(join(copy.agent, "skill-filter.json"), config);
	const { HOME } = process.env;
	t.after(() => Object.assign(process.env, { HOME }));
	let folder = "";
	const pathOf = (name: string) => join(folder, name, "SKILL.md");
	const x = await open(script, [copy.plugin], (home) => {
		folder = join(home, ".agents/skills");
		process.env.HOME = home; // the worker is on the machine of the skills, as in a real install
		for (const [name, description] of skills) {
			mkdirSync(dirname(pathOf(name)), { recursive: true });
			const more = name === "secret" ? "disable-model-invocation: true\n" : "";
			writeFileSync(pathOf(name), `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n${more}---\nBODY OF ${name}\n`);
		}
	});
	return { ...x, pathOf };
}
type Request = Awaited<ReturnType<typeof open>>["requests"] extends () => (infer R)[] ? R : never;
/**
 * The section as the model has it in this request. Tests do not read it in the first request: at a high load, Roam can
 * send that one before its worker has the skill list. The next request has it.
 */
const section = ({ messages }: Request) =>
	messages.reduce((shown, { role, sections }) => (role === "system" && sections?.skills !== undefined ? sections.skills : shown), undefined) ?? undefined;
const names = (text = "") => [...text.matchAll(/<name>(.*)<\/name>/g)].map(([, name]) => name);

test("skill-filter: with no config file all skills are hidden, as in pi", async (t) => {
	const x = await withConfig(t, undefined, [callAnswer("skill_search", { query: "notes" }), "done"]);
	try {
		await x.say("start");
		assert.match(section(x.requests()[1]) ?? "", /^2 skills are hidden in this project\./);
		assert.ok(textOf((await x.results())[0]).includes(x.pathOf("memory")));
		assert.equal(x.log(), "");
	} finally {
		await x.close();
	}
});

test("skill-filter: a broken config file gives Roam's own section, and the log has the reason 1 time", async (t) => {
	const x = await withConfig(t, '{ "alwaysload": [] }', [callAnswer("spy_strict", { word: "a" }), "done"]);
	try {
		await x.say("start");
		assert.deepEqual(names(section(x.requests()[1])).sort(), ["films", "memory"]);
		assert.ok(!x.requests()[0].tools.some(({ name }) => name === "skill_search"));
		assert.match(x.log(), /^roam\/ext skill-filter: .*unknown key "alwaysload".*$/);
	} finally {
		await x.close();
	}
});

test("skill-filter: the prompt has the alwaysLoad skills and a pointer; the search finds the others", async (t) => {
	const x = await withConfig(t, JSON.stringify({ projects: { "/": { alwaysLoad: ["memory", "typo"] } } }), [
		callsAnswer([
			{ tool: "skill_search", args: { query: "transcript of a video" } },
			{ tool: "skill_search", args: { query: "old sessions" } },
			{ tool: "skill_search", args: { query: "skill", limit: 0 } },
		]),
		"done",
	]);
	try {
		await x.say("start");
		const [, second] = x.requests();
		const text = section(second);
		assert.deepEqual(names(text), ["memory"]);
		assert.match(text, /^The following skills provide/);
		assert.match(text, /<description>Search old sessions &amp; notes<\/description>/);
		assert.match(text, /<\/available_skills>\n\n1 skill is hidden in this project\..*skill_search/);

		// The results come in the order in which the calls end.
		const texts = (await x.results()).map(textOf);
		const [films, none, wrong] = [/^films/, /^No hidden/, /Validation/].map((form) => texts.find((found) => form.test(found)) ?? "");
		assert.ok(films.startsWith(`films (score `), films);
		assert.ok(films.includes(`) ${x.pathOf("films")}\n`), "the full path: the read tool gets it on the machine of the session");
		assert.ok(films.includes(SKILLS.films), "the description as its author wrote it");
		assert.ok(!films.includes("secret"), "a skill that Roam keeps from the model");
		assert.match(none, /No hidden skill matches "old sessions"/);
		assert.match(wrong, /limit/);
		assert.match(x.log(), /^roam\/ext skill-filter: .*"typo".*$/);

		// A person still uses each skill, by `@`.
		const mention = { kind: "mention", type: "pi.prompt.skill", subject: { name: "films" }, label: "films" };
		await (await x.branch()).submit(mention, "followUp", crypto.randomUUID());
		const third = await until("the request with the skill", () => x.requests()[2]);
		assert.ok(JSON.stringify(third.messages).includes("BODY OF films"));
		assert.equal(section(third), text);
	} finally {
		await x.close();
	}
});

test("skill-filter: all skills hidden; a subagent has the same section and search", async (t) => {
	const x = await withConfig(t, '{ "projects": {} }', [
		callAnswer("skill_search", { query: "notes" }),
		callAnswer("codemode", { code: SPAWN }),
		"done",
	]);
	try {
		await x.say("start");
		const other = x.requests().filter(({ conversation }) => conversation !== x.link.main());
		assert.ok(other.length > 0, "the subagent asked the model");
		for (const request of [x.requests().at(-1) as Request, other[0]]) {
			const text = section(request);
			assert.match(text, /^2 skills are hidden in this project\./);
			assert.ok(!text.includes("available_skills"));
		}
		for (const key of [undefined, other[0].conversation]) assert.ok(textOf((await x.results(key))[0]).includes(x.pathOf("memory")));
	} finally {
		await x.close();
	}
});

test("skill-filter: a person without skills gets no section, and the search tells it", async (t) => {
	const x = await withConfig(t, "{}", [callAnswer("skill_search", { query: "notes" }), "done"], []);
	try {
		await x.say("start");
		assert.equal(section(x.requests()[1]), undefined);
		assert.match(textOf((await x.results())[0]), /^No hidden skill matches "notes"/);
		assert.equal(x.log(), "");
	} finally {
		await x.close();
	}
});

test("skill-filter: a section with a new form passes whole, with 1 line in the log", async (t) => {
	const log = t.mock.method(console, "error", () => {});
	const list = shortList(filter, { alwaysLoad: [], projects: {} });
	const block = "  <skill>\n    <name>a</name>\n    <description>b</description>\n    <location>/c</location>\n  </skill>";
	const inside = (text: string) => `Words.\n\n<available_skills>\n${text}\n</available_skills>`;
	assert.match(list(inside(block), "/").text, /^1 skill is hidden/);
	assert.equal(log.mock.callCount(), 0);
	const odd = [
		"Skills: a, b",
		inside(""),
		inside(`${block}\n  <skill name="new">d</skill>`),
		inside(block.replace("</location>", "</location>\n    <when>always</when>")),
		`${inside(block)}\nNew words.`,
	];
	for (const text of odd) assert.deepEqual(list(text, "/"), { text, hidden: [] }, text);
	assert.equal(log.mock.callCount(), 1);
});

test("skill-filter: the model reads the words and the arguments of the pi extension", async (t) => {
	process.env.SKILL_FILTER_CONFIG = join(EXT, "no such file");
	t.after(() => delete process.env.SKILL_FILTER_CONFIG);
	const { extensions, errors } = await discoverAndLoadExtensions([join(EXT, "../../pi/.pi/agent/extensions/skill-filter.ts")], EXT, EXT);
	assert.deepEqual(errors, []);
	const theirs = extensions[0].tools.get("skill_search")?.definition;
	assert.equal(DESCRIPTION, theirs?.description);
	assert.deepEqual(parameters, JSON.parse(JSON.stringify(theirs?.parameters)));
});
