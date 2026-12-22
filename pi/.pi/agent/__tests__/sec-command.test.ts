/**
 * /sec command arguments and the tool_result backstop.
 *
 * - "" lists names, "NAME" adds, "-d NAME" removes.
 * - A value after the name is refused: the masked prompt asks for it.
 * - The backstop redacts results of other tools (read, grep, MCP). It
 *   returns nothing when no secret shows, so pi keeps the result as is.
 */
import { describe, it, expect } from "vitest";
import { parseSecArgs, backstopPatch } from "../sec-lib/command.ts";

const KEY = "s3cr3t-Value_42";
const e = [{ name: "K", value: KEY }];

describe("parseSecArgs", () => {
	it.each([
		["", { kind: "list" }],
		["   ", { kind: "list" }],
		["GH_TOKEN", { kind: "add", name: "GH_TOKEN" }],
		[" GH_TOKEN ", { kind: "add", name: "GH_TOKEN" }],
		["-d GH_TOKEN", { kind: "del", name: "GH_TOKEN" }],
		["gh_token", { kind: "add", name: "GH_TOKEN" }],
		["Gh_Token", { kind: "add", name: "GH_TOKEN" }],
		["-d mykey", { kind: "del", name: "MYKEY" }],
	])("reads %j", (args, want) => {
		expect(parseSecArgs(args)).toEqual(want);
	});

	it.each(["1A", "_a", "my-key", "key:value", "-d", "-d 1a"])("refuses the name in %j", (args) => {
		expect(parseSecArgs(args)).toMatchObject({ kind: "error", message: expect.stringMatching(/name/i) });
	});

	it.each(["GH_TOKEN ghp_abc123", "-d GH_TOKEN extra"])("refuses extra words in %j", (args) => {
		expect(parseSecArgs(args)).toMatchObject({ kind: "error", message: expect.stringMatching(/prompt/i) });
	});
});

describe("backstopPatch", () => {
	it("redacts content, details and structuredContent", () => {
		const r = {
			content: [{ type: "text", text: `x ${KEY}` }],
			details: { path: "/a", preview: KEY },
			structuredContent: { v: KEY },
		};
		expect(backstopPatch(r, e)).toEqual({
			content: [{ type: "text", text: "x [sec:K]" }],
			details: { path: "/a", preview: "[sec:K]" },
			structuredContent: { v: "[sec:K]" },
		});
	});

	it("returns nothing when no secret shows", () => {
		expect(backstopPatch({ content: [{ type: "text", text: "clean" }], details: { a: 1 } }, e)).toBeUndefined();
	});

	it("returns nothing when the store is empty", () => {
		expect(backstopPatch({ content: [{ type: "text", text: KEY }] }, [])).toBeUndefined();
	});
});
