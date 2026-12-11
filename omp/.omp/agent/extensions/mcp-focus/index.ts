import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { filterActive, MCP_PREFIX, parsePinned, rankTools } from "./focus";

const SEARCH_TOOL = "mcp_search";
const CONFIG_PATH = join(import.meta.dir, "mcp-focus.json");

/** Shows only pinned MCP tools; `mcp_search` enables the hidden ones on demand. */
export default function mcpFocus(pi: ExtensionAPI) {
	let pinned: string[] | undefined;
	let configError: string | undefined;
	try {
		pinned = parsePinned(existsSync(CONFIG_PATH) ? readFileSync(CONFIG_PATH, "utf8") : undefined);
	} catch (err) {
		configError = `mcp-focus: ${String(err)}. All MCP tools stay visible.`;
	}
	// One set per session: the factory runs again for each subagent.
	const revealed = new Set<string>();

	// Only removes names, so tool limits of other modes stay intact.
	const apply = async () => {
		if (!pinned || !pi.getAllTools().some(tool => tool.name === SEARCH_TOOL)) return;
		const active = pi.getActiveTools();
		const next = filterActive(active, pinned, revealed);
		if (next.length !== active.length) await pi.setActiveTools(next);
	};

	pi.on("session_start", async (_event, ctx) => {
		if (configError) ctx.ui.notify(configError, "warning");
		await apply();
	});
	// Reloads and late server connections enable all MCP tools again. omp builds the system
	// prompt in before_agent_start; turn_start also covers servers that connect between steps.
	pi.on("before_agent_start", apply);
	pi.on("turn_start", apply);

	pi.registerTool({
		name: SEARCH_TOOL,
		label: "MCP search",
		description:
			"Find and enable hidden MCP tools. Only pinned MCP tools are listed; all other tools of the connected MCP servers are hidden. Search with keywords for the server and the action, for example `linear create issue`. The best matches become callable tools at your next step.",
		parameters: pi.zod.object({
			query: pi.zod.string().describe("Keywords: server name and action"),
			limit: pi.zod.number().int().min(1).max(10).optional().describe("Number of tools to enable (default 3)"),
		}),
		approval: "read",
		async execute(_toolCallId, params) {
			const active = pi.getActiveTools();
			const activeNames = new Set(active);
			const hidden = pi.getAllTools().filter(tool => tool.name.startsWith(MCP_PREFIX) && !activeNames.has(tool.name));
			const matches = rankTools(hidden, params.query, params.limit ?? 3);
			if (matches.length === 0) {
				const text = `No hidden MCP tool matches "${params.query}". ${hidden.length} MCP tools are hidden.`;
				return { content: [{ type: "text", text }], details: {} };
			}
			for (const match of matches) revealed.add(match.name);
			await pi.setActiveTools([...active, ...matches.map(match => match.name)]);
			const lines = matches.map(match => `- ${match.name}: ${match.summary}`);
			const text = `Enabled these tools. Call them directly at your next step:\n${lines.join("\n")}`;
			return { content: [{ type: "text", text }], details: {} };
		},
	});
}
