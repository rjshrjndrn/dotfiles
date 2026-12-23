import { describe, expect, it } from "vitest";
import { btwPrompt, extractInject, renderBtw, sideMessages } from "../omp-lib/btw.ts";

/**
 * /btw: a side question to the main model. It sees the context the main agent
 * last sent, gets the answer in a widget, and never writes to the session.
 * An <inject> block in the answer is a draft steer the user can send.
 */

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const call = (...ids: string[]) => ({ role: "assistant", content: ids.map((id) => ({ type: "toolCall", id, name: "bash", arguments: {} })) });
const result = (id: string) => ({ role: "toolResult", toolCallId: id, content: [] });
const sys = { role: "system", content: "prompt" };

describe("btwPrompt", () => {
	it("wraps the question and asks for a draft <inject> only when the user wants a change", () => {
		const p = btwPrompt("why X?");
		expect(p).toMatch(/^<btw>\n/);
		expect(p).toMatch(/Question:\nwhy X\?\n<\/btw>$/);
		expect(p).toContain("<inject>");
		expect(p).toContain("NEVER claim it was already sent");
	});
});

describe("sideMessages", () => {
	it("is the sent context, then the messages since, then the btw question", () => {
		const m = sideMessages([sys, user("a")] as any, [{ role: "assistant", content: [{ type: "text", text: "b" }] }] as any, "q", 5);
		expect(m.map((x: any) => x.role)).toEqual(["system", "user", "assistant", "user"]);
		expect(m[3]).toEqual({ role: "user", content: [{ type: "text", text: btwPrompt("q") }], timestamp: 5 });
	});

	it("cuts a tool call that has no result yet (the provider rejects it), and what follows it", () => {
		const m = sideMessages([sys, user("a")] as any, [call("1", "2"), result("1")] as any, "q", 0);
		expect(m.map((x: any) => x.role)).toEqual(["system", "user", "user"]);
	});

	it("a follow-up puts the earlier btw turns between the context and the new question", () => {
		const earlier = [user("old q"), { role: "assistant", content: [{ type: "text", text: "old a" }] }];
		const m = sideMessages([sys, user("a")] as any, [call("1")] as any, "q", 0, earlier as any);
		expect(m.map((x: any) => x.content[0]?.text ?? x.content)).toEqual(["prompt", "a", "old q", "old a", btwPrompt("q")]);
	});

	it("keeps a tool call whose results all came", () => {
		const m = sideMessages([sys, user("a")] as any, [call("1"), result("1")] as any, "q", 0);
		expect(m.map((x: any) => x.role)).toEqual(["system", "user", "assistant", "toolResult", "user"]);
	});
});

describe("extractInject", () => {
	it("gives the text of the last closed block, trimmed", () => {
		expect(extractInject("ok\n<inject> Do A. </inject>\n<inject>Do B.</inject>")).toBe("Do B.");
	});
	it("gives nothing for no block or an open block", () => {
		expect(extractInject("just an answer")).toBeUndefined();
		expect(extractInject("x <inject>Do A")).toBeUndefined();
	});
});

const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s };
const measure = {
	truncateToWidth: (s: string, w: number) => s.slice(0, w),
	wrapTextWithAnsi: (s: string, w: number) => s.match(new RegExp(`.{1,${w}}`, "g")) ?? [""],
};

describe("renderBtw", () => {
	const base = { question: "why?", answer: "", status: "running" as const, injectSent: false, expanded: false };

	it("shows nothing when closed", () => {
		expect(renderBtw(undefined, 40, theme, measure, 10)).toEqual([]);
	});

	it("a running answer shows the header, the text and a close hint", () => {
		expect(renderBtw({ ...base, answer: "line one\nline two" }, 40, theme, measure, 10)).toEqual([
			" BTW why? …",
			" line one",
			" line two",
			" /btw closes",
		]);
	});

	it("an <inject> block shows as a steer line; a done answer offers alt+i", () => {
		const s = { ...base, status: "done" as const, answer: "Yes.\n<inject>Use B.</inject>" };
		expect(renderBtw(s, 40, theme, measure, 10)).toEqual([" BTW why?", " Yes.", " ▸ steer: Use B.", " alt+i steers · /btw closes"]);
		expect(renderBtw({ ...s, injectSent: true }, 40, theme, measure, 10).at(-1)).toBe(" steer sent · /btw closes");
	});

	it("the trailing <next> guess (prediction module) does not show", () => {
		const s = { ...base, status: "done" as const, answer: "Yes.\n\n<next>send it</next>" };
		expect(renderBtw(s, 40, theme, measure, 10)).toEqual([" BTW why?", " Yes.", " /btw closes"]);
	});

	it("earlier turns show as one question line each; a click (expanded) shows their answers", () => {
		const s = { ...base, question: "two", answer: "b", earlier: [{ question: "one", answer: "a" }] };
		expect(renderBtw(s, 40, theme, measure, 10)).toEqual([" BTW one", " BTW two …", " b", " /btw closes"]);
		expect(renderBtw({ ...s, expanded: true }, 40, theme, measure, 10)).toEqual([" BTW one", " a", " BTW two …", " b", " /btw closes"]);
	});

	it("an error shows its message", () => {
		expect(renderBtw({ ...base, status: "error", error: "401" }, 40, theme, measure, 10)).toEqual([" BTW why? ✗", " error: 401", " /btw closes"]);
	});

	it("long text: running shows the tail, done shows the head; a click (expanded) shows all", () => {
		const answer = ["a", "b", "c", "d", "e"].join("\n");
		expect(renderBtw({ ...base, answer }, 40, theme, measure, 5)).toEqual([" BTW why? …", " … 3 lines above", " d", " e", " /btw closes"]);
		expect(renderBtw({ ...base, status: "done", answer }, 40, theme, measure, 5)).toEqual([" BTW why?", " a", " b", " … 3 more lines (click)", " /btw closes"]);
		expect(renderBtw({ ...base, status: "done", answer, expanded: true }, 40, theme, measure, 5)).toHaveLength(7);
	});

	it("wraps to the width minus the indent", () => {
		expect(renderBtw({ ...base, answer: "abcdefgh" }, 5, theme, measure, 10).slice(1, 3)).toEqual([" abcd", " efgh"]);
	});
});
