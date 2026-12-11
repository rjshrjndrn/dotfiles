import { describe, expect, test } from "bun:test";
import { filterActive, parsePinned, rankTools } from "./focus";

describe("parsePinned", () => {
	test("a missing config pins nothing", () => {
		expect(parsePinned(undefined)).toEqual([]);
	});

	test("returns the pinned globs", () => {
		expect(parsePinned('{ "pinned": ["mcp__cc_*", "mcp__linear_get_issue"] }')).toEqual([
			"mcp__cc_*",
			"mcp__linear_get_issue",
		]);
	});

	test("rejects malformed JSON", () => {
		expect(() => parsePinned("{ pinned: ")).toThrow();
	});

	test("rejects a pinned value that is not a list of strings", () => {
		expect(() => parsePinned('{ "pinned": "mcp__cc_*" }')).toThrow(/pinned/);
		expect(() => parsePinned('{ "pinned": [1] }')).toThrow(/pinned/);
		expect(() => parsePinned("[]")).toThrow(/pinned/);
	});
});

describe("filterActive", () => {
	const active = ["read", "mcp__cc_query_docs", "mcp__linear_get_issue", "mcp__linear_list_teams", "bash"];

	test("hides every MCP tool that no glob pins, and keeps the order of the others", () => {
		expect(filterActive(active, ["mcp__cc_*", "mcp__linear_get_issue"], new Set())).toEqual([
			"read",
			"mcp__cc_query_docs",
			"mcp__linear_get_issue",
			"bash",
		]);
	});

	test("never hides a tool that is not an MCP tool", () => {
		expect(filterActive(active, [], new Set())).toEqual(["read", "bash"]);
	});

	test("keeps tools that a search revealed", () => {
		expect(filterActive(active, [], new Set(["mcp__linear_list_teams"]))).toEqual([
			"read",
			"mcp__linear_list_teams",
			"bash",
		]);
	});
});

describe("rankTools", () => {
	const tools = [
		{ name: "mcp__linear_list_teams", description: "List teams in the workspace" },
		{ name: "mcp__linear_save_issue", description: "Create or update a Linear issue.\nSecond line." },
		{ name: "mcp__notion_search", description: "Search Notion pages" },
		{ name: "mcp__linear_list_issues", description: "List issues in the user's Linear workspace" },
	];

	test("ranks name hits above description hits", () => {
		expect(rankTools(tools, "linear issue", 3).map(t => t.name)).toEqual([
			"mcp__linear_list_issues",
			"mcp__linear_save_issue",
			"mcp__linear_list_teams",
		]);
	});

	test("matches case-insensitively and on any separator", () => {
		expect(rankTools(tools, "Notion-SEARCH", 5).map(t => t.name)).toEqual(["mcp__notion_search"]);
	});

	test("drops tools with no hit and applies the limit", () => {
		expect(rankTools(tools, "teams", 5).map(t => t.name)).toEqual(["mcp__linear_list_teams"]);
		expect(rankTools(tools, "linear", 1)).toHaveLength(1);
		expect(rankTools(tools, "calendar", 5)).toEqual([]);
	});

	test("summarizes with the first description line", () => {
		expect(rankTools(tools, "save", 1)).toEqual([
			{ name: "mcp__linear_save_issue", summary: "Create or update a Linear issue." },
		]);
	});
});
