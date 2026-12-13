import { describe, it, expect } from "vitest";
import { readGroups, readTarget, ReadGroupStore, groupedRead } from "../omp-lib/read-group.ts";

/**
 * OMP read group (port of oh-my-pi ReadGroup).
 *
 * Consecutive `read` calls in one assistant message draw as one row:
 *   read (3)
 *   ├─ /a.ts ✓
 *   ├─ /b.ts:10-19 …
 *   └─ /c.ts ✗
 * The first read (leader) draws the tree; the others (followers) are hidden.
 * A follower that failed or that the user expanded draws its normal row.
 * Single reads draw as before.
 */

const call = (id: string, name = "read", args: object = { path: `/${id}` }) => ({ type: "toolCall", id, name, arguments: args });

describe("readGroups", () => {
	it("groups runs of 2+ consecutive reads; other tools and text split runs", () => {
		const g = readGroups([
			{ type: "text", text: "Reading." },
			call("a"),
			call("b"),
			call("x", "bash"),
			call("c"),
			{ type: "text", text: "now d" },
			call("d"),
			call("e"),
			call("f"),
		]);
		expect(g.get("a")).toEqual(["a", "b"]);
		expect(g.get("b")).toEqual(["a", "b"]);
		expect(g.has("c")).toBe(false);
		expect(g.has("x")).toBe(false);
		expect(g.get("f")).toEqual(["d", "e", "f"]);
	});

	it("does not split on empty text", () => {
		expect(readGroups([call("a"), { type: "text", text: " \n" }, call("b")]).get("b")).toEqual(["a", "b"]);
	});
});

describe("readTarget", () => {
	it("shows path and line range like pi's read row", () => {
		expect(readTarget({ path: "/a" })).toBe("/a");
		expect(readTarget({ path: "/a", offset: 10, limit: 10 })).toBe("/a:10-19");
		expect(readTarget({ path: "/a", limit: 3 })).toBe("/a:1-3");
		expect(readTarget({ path: "/a", offset: 5 })).toBe("/a:5");
		expect(readTarget({})).toBe("");
	});
});

describe("ReadGroupStore", () => {
	it("ingest returns the ids whose group changed", () => {
		const s = new ReadGroupStore();
		expect(s.ingest([call("a")])).toEqual([]);
		expect(s.ingest([call("a"), call("b")]).sort()).toEqual(["a", "b"]);
		expect(s.ingest([call("a"), call("b")])).toEqual([]);
	});

	it("setStatus returns the leader to redraw only when a member's status changes", () => {
		const s = new ReadGroupStore();
		s.ingest([call("a"), call("b")]);
		expect(s.setStatus("b", "pending")).toBe("a");
		expect(s.setStatus("b", "pending")).toBeUndefined();
		expect(s.setStatus("b", "ok")).toBe("a");
		expect(s.setStatus("z", "ok")).toBeUndefined();
	});
});

describe("groupedRead renderer", () => {
	class Text { constructor(public text: string, public px = 0, public py = 0) {} }
	class Container {
		children: any[] = [];
		addChild(c: any) { this.children.push(c); }
		clear() { this.children = []; }
	}
	class Box extends Container {
		constructor(public px: number, public py: number, public bgFn: (s: string) => string) { super(); }
	}
	const ui = { Text, Container, Box } as any;
	const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s, bg: (c: string, s: string) => `<${c}>${s}` } as any;
	const def = {
		renderCall: (args: any) => new Text(`read ${args.path}`),
		renderResult: (r: any) => new Text(`result ${r.content}`),
	};
	const ctx = (o: object = {}) => ({ state: {}, outputPad: 2, isPartial: false, isError: false, expanded: false, invalidate: () => {}, ...o }) as any;
	const setup = () => {
		const store = new ReadGroupStore();
		store.ingest([call("a"), call("b", "read", { path: "/b", offset: 10, limit: 10 }), call("c")]);
		return { store, r: groupedRead(def, store, ui) };
	};

	it("uses its own shell", () => {
		expect(setup().r.renderShell).toBe("self");
	});

	it("draws a single read as a padded box with call and result, tone by status", () => {
		const { r } = setup();
		const c = ctx({ toolCallId: "solo", isError: true });
		const box = r.renderCall({ path: "/s" }, theme, c) as any;
		const res = r.renderResult({ content: "boom" }, { expanded: false, isPartial: false }, theme, c) as any;
		expect(box).toBeInstanceOf(Box);
		expect([box.px, box.py, box.bgFn("x")]).toEqual([2, 1, "<toolErrorBg>x"]);
		expect(box.children.map((t: any) => t.text)).toEqual(["read /s", "result boom"]);
		expect(res.children).toEqual([]);
	});

	it("hides a collapsed, successful follower", () => {
		const { r } = setup();
		const c = ctx({ toolCallId: "b" });
		expect((r.renderCall({ path: "/b" }, theme, c) as any).children).toEqual([]);
		expect((r.renderResult({ content: "x" }, {}, theme, c) as any).children).toEqual([]);
	});

	it("draws a failed or expanded follower as its normal row", () => {
		const { r } = setup();
		for (const o of [{ isError: true }, { expanded: true }]) {
			const box = r.renderCall({ path: "/b" }, theme, ctx({ toolCallId: "b", ...o })) as any;
			expect(box.children.map((t: any) => t.text)).toEqual(["read /b"]);
		}
	});

	it("leader draws the tree with each member's status", () => {
		const { r } = setup();
		const leader = ctx({ toolCallId: "a" });
		r.renderCall({ path: "/b" }, theme, ctx({ toolCallId: "b", isPartial: true }));
		r.renderCall({ path: "/c" }, theme, ctx({ toolCallId: "c", isError: true }));
		const box = r.renderCall({ path: "/a" }, theme, leader) as any;
		expect(box.bgFn("x")).toBe("<toolPendingBg>x");
		expect(box.children.map((t: any) => t.text)).toEqual(["read (3)\n├─ /a ✓\n├─ /b:10-19 …\n└─ /c ✗"]);
	});

	it("a follower status change redraws the leader", () => {
		const { r } = setup();
		let redraws = 0;
		r.renderCall({ path: "/a" }, theme, ctx({ toolCallId: "a", invalidate: () => redraws++ }));
		r.renderCall({ path: "/b" }, theme, ctx({ toolCallId: "b", isPartial: true }));
		r.renderCall({ path: "/b" }, theme, ctx({ toolCallId: "b" }));
		expect(redraws).toBe(2);
	});

	it("expanded leader adds its own result; members without a row yet are pending", () => {
		const { r } = setup();
		const c = ctx({ toolCallId: "a", expanded: true });
		const box = r.renderCall({ path: "/a" }, theme, c) as any;
		r.renderResult({ content: "A" }, {}, theme, c);
		expect(box.children.map((t: any) => t.text)).toEqual(["read (3)\n├─ /a ✓\n├─ /b:10-19 …\n└─ /c …", "result A"]);
	});
});
