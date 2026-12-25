// skill-filter: Roam's skill section shows only the `alwaysLoad` skills; the tool `skill_search` finds the others.
// It works only with a file `skill-filter.json` in this plugin's folder, in the format of the pi extension.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { pluginFile } from "@earendil-works/chord/plugins";
import type { Context } from "@earendil-works/pi-roam/v1";
import { type Extension, type PromptSection, type ToolExecutionApi, wrapSection } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Config from "../../../pi/.pi/agent/skill-filter-lib/config.ts";
import type * as Filter from "../../../pi/.pi/agent/skill-filter-lib/filter.ts";
import type * as Search from "../../../pi/.pi/agent/skill-filter-lib/search.ts";
import { library, safe, tell } from "./user.ts";

const PORT = "skill-filter";
const LIST = /^([^]*<available_skills>\n)([^]+)(<\/available_skills>)$/;
const SKILL = / {2}<skill>\n {4}<name>([^<]*)<\/name>\n {4}<description>([^<]*)<\/description>\n {4}<location>([^<]*)<\/location>\n {2}<\/skill>\n/g;
const SIGNS: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const plain = (xml: string) => xml.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => SIGNS[name]);

/** Splits Roam's section for a folder: the text for the prompt, and the skills that are not in it. */
export function shortList({ alwaysLoadFor, pointerLine, selectSkills, unknownNames }: typeof Filter, config: Filter.AlwaysLoadConfig) {
	return (text: string, cwd: string) => {
		const whole = { text, hidden: [] as Search.SearchDoc[] };
		return safe(PORT, () => {
			const [, head, list, end] = LIST.exec(text) ?? [];
			if (!list || list.replace(SKILL, "") !== "") throw new Error("Roam's skill list has a new form, so it shows all skills");
			const skills = [...list.matchAll(SKILL)].map(([block, name, description, location]) => ({
				...{ block, name: plain(name), description: plain(description), filePath: plain(location) },
			}));
			const keep = alwaysLoadFor(cwd, config, homedir());
			for (const name of unknownNames(keep, skills)) tell(PORT, `no skill has the alwaysLoad name "${name}"`);
			const { visible, hidden } = selectSkills(skills, keep);
			const shown = visible.length > 0 && head + visible.map(({ block }) => block).join("") + end;
			return { text: [shown, pointerLine(hidden)].filter(Boolean).join("\n\n"), hidden };
		}, whole);
	};
}

export function skillFilter(name: string): Extension {
	const file = pluginFile("skill-filter.json");
	if (!existsSync(file)) return { name };
	const { loadStrictConfig } = library("skill-filter-lib/config.ts") as typeof Config;
	const filter = library("skill-filter-lib/filter.ts") as typeof Filter;
	const { buildIndex, searchSkills } = library("skill-filter-lib/search.ts") as typeof Search;
	const split = shortList(filter, loadStrictConfig(file));
	let roams: PromptSection | undefined;

	const search = defineTool({
		name: "skill_search",
		description:
			"Search the skills that are hidden in this project by plain words about the task. " +
			"Returns the best matches with name, score, SKILL.md path and description. Read the SKILL.md to use a skill.",
		direct: true,
		replay: "safe",
		parameters: {
			type: "object",
			properties: {
				query: { type: "string", description: "Plain words about the task, e.g. 'youtube transcript' or 'swing breakout scan'" },
				limit: { type: "integer", minimum: 1, maximum: 20, description: "Most results (default 5)" },
			},
			required: ["query"],
		},
		execute: async ({ query, limit }: { query: string; limit?: number }, api: ToolExecutionApi, context: Context) => {
			// Roam's list as it is now: it survives a stop of the worker, and it has only what this conversation may use.
			const text = await roams?.render({ conversationId: api.conversationId, env: api.env } as never, context);
			const hidden = text ? split(text, api.env?.cwd ?? "").hidden : [];
			// "~" as the home shortens no path: the read tool of another machine gets the full one.
			return { output: [{ type: "text", text: filter.formatHits(query, searchSkills(buildIndex(hidden), query, limit), "~") }] };
		},
	} as never);
	const section = wrapSection("skills", (base) => {
		roams = base;
		return {
			...base,
			render: async (input, context) => {
				const text = await base.render(input, context);
				return text && split(text, input.env?.cwd ?? "").text;
			},
		};
	});
	return { name, tools: [search], wraps: [section] };
}
