export const MCP_PREFIX = "mcp__";

export interface ToolText {
	name: string;
	description: string;
}

export interface Match {
	name: string;
	summary: string;
}

/** Reads the pinned globs from the config text. A missing config pins nothing. */
export function parsePinned(text: string | undefined): string[] {
	if (text === undefined) return [];
	const config: unknown = JSON.parse(text);
	const pinned = config && typeof config === "object" && "pinned" in config ? config.pinned : undefined;
	if (!Array.isArray(pinned) || !pinned.every(item => typeof item === "string")) {
		throw new Error('mcp-focus.json: "pinned" must be a list of tool-name globs');
	}
	return pinned;
}

/** Removes each MCP tool that no glob pins and no search revealed. Never adds a name. */
export function filterActive(active: string[], pinned: string[], revealed: ReadonlySet<string>): string[] {
	const globs = pinned.map(pattern => new Bun.Glob(pattern));
	return active.filter(
		name => !name.startsWith(MCP_PREFIX) || revealed.has(name) || globs.some(glob => glob.match(name)),
	);
}

/** Ranks tools by query words: a hit in the name counts 3, a hit only in the description counts 1. */
export function rankTools(tools: ToolText[], query: string, limit: number): Match[] {
	const words = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
	return tools
		.map(tool => {
			const name = tool.name.toLowerCase();
			const description = tool.description.toLowerCase();
			let score = 0;
			for (const word of words) score += name.includes(word) ? 3 : description.includes(word) ? 1 : 0;
			return { tool, score };
		})
		.filter(entry => entry.score > 0)
		.sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
		.slice(0, limit)
		.map(({ tool }) => ({ name: tool.name, summary: tool.description.split("\n", 1)[0] }));
}
