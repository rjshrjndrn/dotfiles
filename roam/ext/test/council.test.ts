// `/council <goal>`: a prompt template of Roam with the text of pi's command. Only the part about the tools of the agents differs.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildCouncilMessage } from "../../../pi/.pi/agent/adhoc-commands-lib/council/prompt.ts";
import { EXT, open, textOf, until } from "./open.ts";

const FILE = join(EXT, "prompts/council.md");
const NO_GOAL = "No goal is given. Ask the user for it, and do nothing else.";
const TOOLS = /`subagent` starts an agent\..*\n/;
const inRoam = (goal: string) => {
	const body = readFileSync(FILE, "utf8").replace(/^---\n[^]*?\n---\n/, "");
	const tools = body.match(/# Agents\n(.*\n)/)?.[1] ?? "";
	return buildCouncilMessage(goal).replace(TOOLS, () => tools).trim();
};

test("the template is pi's text, with Roam's tools for the agents", () => {
	const file = readFileSync(FILE, "utf8");
	assert.match(buildCouncilMessage(""), TOOLS);
	assert.ok(file.trim().endsWith(inRoam(`\${ARGUMENTS:-${NO_GOAL}}`)));
	assert.match(file, /^---\ndescription: .+\nargument-hint: <goal>\n---\n/);
	for (const name of ["spawn", "send", "stop"]) assert.match(file, new RegExp(`\`${name}\``));
	assert.doesNotMatch(file, /`subagent(_ctl)?`|tool_search/);
});

for (const [typed, goal] of [["/council make the tests fast", "make the tests fast"], ["/council it's $1 and ${HOME}", "it's $1 and ${HOME}"], ["/council", NO_GOAL]]) {
	test(`the model gets the council and the goal: ${typed}`, async (t) => {
		const x = await open(["done"], [EXT], (home) => {
			const prompts = join(home, ".config/pi/prompts");
			mkdirSync(prompts, { recursive: true });
			symlinkSync(FILE, join(prompts, "council.md"));
		});
		t.after(() => x.close());
		// Not `say`: it waits for the typed text, and Roam stores the filled one.
		await x.link.submit(typed, "followUp", randomUUID());
		await until("the request", () => x.requests().length > 0);
		const asked = x.requests()[0].messages.filter(({ role }) => role === "user").map(textOf).join("\n");
		assert.ok(asked.trim().endsWith(inRoam(goal)), asked.slice(-300));
	});
}
