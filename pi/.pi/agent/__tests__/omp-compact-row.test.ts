import { describe, it, expect } from "vitest";
import { CallStore, compactRow } from "../omp-lib/compact-row.ts";

/**
 * OMP compact rows (port of oh-my-pi display.toolActivity "concise").
 *
 * Collapsed: one line per tool call. pi puts a blank line above each row, so
 * the first call of a message (leader) draws the lines of all calls in it:
 *   19:45:55 ✓ read Reading statusLine preset 5ms
 *   19:46:09 ✗ bash Setting compact UI settings — [exit code 127] 133ms
 * A run goes on across assistant messages that show nothing (hidden thinking only),
 * so a chain of single calls is one block. Visible text, a user or custom message ends it.
 * Ctrl+O (expanded): every row draws its own card: intent header + the tool's normal render.
 */

const call = (id: string, name = "read", args: object = { path: `/${id}` }) => ({ type: "toolCall", id, name, arguments: args });
const msg = (content: any[], timestamp = new Date(2026, 0, 1, 19, 45, 55).getTime()) => ({ role: "assistant", timestamp, content });

describe("CallStore", () => {
	it("ingest learns group, tool and time; returns ids whose group changed", () => {
		const s = new CallStore();
		expect(s.ingest(msg([call("a")]))).toEqual(["a"]);
		expect(s.ingest(msg([call("a"), call("b")])).sort()).toEqual(["a", "b"]);
		expect(s.ingest(msg([call("a"), call("b")]))).toEqual([]);
		expect(s.line("b")).toEqual({ tool: "read", label: "", status: "pending", time: new Date(2026, 0, 1, 19, 45, 55).getTime() });
		expect(s.ingest({ role: "user", content: [call("z")] })).toEqual([]);
	});

	it("calls of all messages that show nothing join one run; tool results do not end it", () => {
		const s = new CallStore();
		s.ingest(msg([{ type: "thinking", thinking: "hm" }, call("a")]));
		s.ingest({ role: "toolResult", toolCallId: "a" });
		expect(s.ingest(msg([{ type: "thinking", thinking: "hm" }, call("b")])).sort()).toEqual(["a", "b"]);
		expect(s.group("a")).toEqual(["a", "b"]);
		expect(s.group("b")).toEqual(["a", "b"]);
	});

	it("visible text starts a new run with the calls of its message", () => {
		const s = new CallStore();
		s.ingest(msg([call("a")]));
		s.ingest(msg([{ type: "text", text: "next" }, call("b"), call("c")]));
		expect(s.group("a")).toEqual(["a"]);
		expect(s.group("b")).toEqual(["b", "c"]);
	});

	it("a user, custom or text-only message ends the run", () => {
		for (const end of [{ role: "user" }, { role: "custom" }, msg([{ type: "text", text: "done" }])]) {
			const s = new CallStore();
			s.ingest(msg([call("a")]));
			s.ingest(end);
			s.ingest(msg([call("b")]));
			expect(s.group("b")).toEqual(["b"]);
		}
	});

	it("a streaming message ingested again joins its run once", () => {
		const s = new CallStore();
		s.ingest(msg([call("a")]));
		s.ingest(msg([call("b")]));
		expect(s.ingest(msg([call("b"), call("c")])).sort()).toEqual(["a", "b", "c"]);
		expect(s.ingest(msg([call("b"), call("c")]))).toEqual([]);
		expect(s.group("c")).toEqual(["a", "b", "c"]);
	});

	it("update returns true only when the line changes", () => {
		const s = new CallStore();
		s.ingest(msg([call("a")]));
		expect(s.update("a", { status: "ok", durationMs: 5 })).toBe(true);
		expect(s.update("a", { status: "ok", durationMs: 5 })).toBe(false);
	});
});

describe("compactRow renderer", () => {
	class Text { constructor(public text: string, public px = 0, public py = 0) {} }
	class Container {
		children: any[] = [];
		addChild(c: any) { this.children.push(c); }
	}
	class Box extends Container {
		constructor(public px: number, public py: number, public bgFn: (s: string) => string) { super(); }
	}
	const ui = { Text, Container, Box, truncateToWidth: (s: string, w: number) => s.slice(0, w), visibleWidth: (s: string) => s.length } as any;
	const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s, bg: (c: string, s: string) => `<${c}>${s}` } as any;
	const def = {
		renderCall: (args: any) => new Text(`call ${JSON.stringify(args)}`),
		renderResult: (r: any) => new Text(`result ${r.content[0].text}`),
	};
	const ctx = (o: object = {}) => ({ state: {}, outputPad: 2, isPartial: false, isError: false, expanded: false, invalidate: () => {}, ...o }) as any;
	const res = (text: string) => ({ content: [{ type: "text", text }] });
	const setup = () => {
		const store = new CallStore();
		store.ingest(msg([call("a", "read", { i: "Reading a", path: "/a" }), call("b", "bash", { i: "Run it", command: "cfg" })]));
		const r = (name: string, d: any = def, useIntent = true) => compactRow(name, d, store, ui, useIntent);
		return { store, r };
	};
	const lines = (component: any, width = 200) => component.render(width);

	it("draws its own shell", () => {
		expect(setup().r("read").renderShell).toBe("self");
	});

	it("leader draws one line per call of its message, read at paint time", () => {
		const { r } = setup();
		const a = ctx({ toolCallId: "a", durationMs: 5 });
		const leader = r("read").renderCall({ i: "Reading a", path: "/a" }, theme, a);
		const b = ctx({ toolCallId: "b", isError: true, durationMs: 133 });
		expect(r("bash").renderCall({ command: "cfg" }, theme, b).children).toEqual([]);
		r("bash").renderResult(res("x\n\nCommand exited with code 127"), { isPartial: false }, theme, b);
		r("bash").renderCall({ i: "Run it", command: "cfg" }, theme, b);
		expect(lines(leader)).toEqual([
			"  19:45:55 ✓ read Reading a 5ms",
			"  19:45:55 ✗ bash Run it — [exit code 127] 133ms",
		]);
	});

	it("a follower change redraws the leader", () => {
		const { r } = setup();
		let redraws = 0;
		r("read").renderCall({}, theme, ctx({ toolCallId: "a", invalidate: () => redraws++ }));
		r("bash").renderCall({}, theme, ctx({ toolCallId: "b", isPartial: true })); // still pending: no redraw
		r("bash").renderCall({}, theme, ctx({ toolCallId: "b", durationMs: 3 }));
		r("bash").renderCall({}, theme, ctx({ toolCallId: "b", durationMs: 3 }));
		r("bash").renderCall({}, theme, ctx({ toolCallId: "b", durationMs: 3, isError: true }));
		expect(redraws).toBe(2);
	});

	it("cuts only the label to fit the width; error and duration stay", () => {
		const { r } = setup();
		const leader = r("read").renderCall({ path: "/a" }, theme, ctx({ toolCallId: "a" }));
		const b = ctx({ toolCallId: "b", isError: true, durationMs: 133 });
		r("bash").renderCall({ i: "Run a long command here", command: "x" }, theme, b);
		r("bash").renderResult(res("Command exited with code 1"), { isPartial: false }, theme, b);
		expect(lines(leader, 48)[1]).toBe("  19:45:55 ✗ bash Run a lo — [exit code 1] 133ms");
		expect(lines(leader, 48)[1].length).toBeLessThanOrEqual(48);
	});

	it("unknown call draws its own line from its args (resume before scan, export)", () => {
		const { r } = setup();
		const c = ctx({ toolCallId: "zz", durationMs: 1500 });
		expect(lines(r("grep").renderCall({ pattern: "foo" }, theme, c))).toEqual(["  ✓ grep foo 1.5s"]);
	});

	it("tools that own an i field do not lose it", () => {
		const { r } = setup();
		const c = ctx({ toolCallId: "zz", expanded: true });
		const box = r("mine", def, false).renderCall({ i: 3, x: 1 }, theme, c);
		expect(box.children.map((t: any) => t.text)).toEqual(['call {"i":3,"x":1}']);
	});

	it("collapsed result is empty and stops the bash timer", () => {
		const { r } = setup();
		const state: any = { interval: setInterval(() => {}, 1000) };
		const c = ctx({ toolCallId: "b", state });
		r("bash").renderCall({}, theme, c);
		expect(r("bash").renderResult(res("ok"), { isPartial: false }, theme, c).children).toEqual([]);
		expect(state.interval).toBeUndefined();
	});

	it("expanded: card with intent header, inner call (args without i) and result, tone by status", () => {
		const { r } = setup();
		const c = ctx({ toolCallId: "b", expanded: true, isError: true });
		const box = r("bash").renderCall({ i: "Run it", command: "cfg" }, theme, c);
		r("bash").renderResult(res("boom"), { isPartial: false, expanded: true }, theme, c);
		expect(box).toBeInstanceOf(Box);
		expect([box.px, box.py, box.bgFn("x")]).toEqual([2, 1, "<toolErrorBg>x"]);
		expect(box.children.map((t: any) => t.text)).toEqual(["Run it", 'call {"command":"cfg"}', "result boom"]);
	});

	it("expanded self-shell tool (edit) gets a plain container, not a box", () => {
		const { r } = setup();
		const box = r("edit", { ...def, renderShell: "self" }).renderCall({ path: "/e" }, theme, ctx({ toolCallId: "e", expanded: true }));
		expect(box).not.toBeInstanceOf(Box);
		expect(box.children.map((t: any) => t.text)).toEqual(['call {"path":"/e"}']);
	});

	it("expanded fallback without renderers: name + args JSON, result text", () => {
		const { r } = setup();
		const c = ctx({ toolCallId: "z", expanded: true });
		const box = r("acm_status", null).renderCall({ x: 1 }, theme, c);
		r("acm_status", null).renderResult(res("fine"), { isPartial: false, expanded: true }, theme, c);
		expect(box.children.map((t: any) => t.text)).toEqual(['acm_status {"x":1}', "fine"]);
	});

	it("each row labels itself: a leader that owns i keeps its followers' intents", () => {
		const { r } = setup();
		const leader = r("read", def, false).renderCall({ i: "own", path: "/a" }, theme, ctx({ toolCallId: "a" }));
		r("bash").renderCall({ i: "Run it", command: "cfg" }, theme, ctx({ toolCallId: "b" }));
		expect(lines(leader).map((l: string) => l.split(" ").slice(5).join(" "))).toEqual(["/a", "Run it"]);
	});

	it("a partial pass (HTML export) does not reset a finished line", () => {
		const { r, store } = setup();
		r("grep").renderCall({}, theme, ctx({ toolCallId: "b", durationMs: 9 }));
		r("grep").renderCall({}, theme, ctx({ toolCallId: "b", isPartial: true }));
		expect(store.line("b")).toMatchObject({ status: "ok", durationMs: 9 });
	});

	it("clicked (expanded) follower draws its card; the leader skips its line", () => {
		const { r } = setup();
		const leader = r("read").renderCall({ path: "/a" }, theme, ctx({ toolCallId: "a" }));
		const card = r("bash").renderCall({ i: "Run it", command: "cfg" }, theme, ctx({ toolCallId: "b", expanded: true }));
		expect(card).toBeInstanceOf(Box);
		expect(lines(leader)).toHaveLength(1);
	});

	it("clicked (expanded) leader draws its card, then the lines of collapsed followers", () => {
		const { r } = setup();
		r("bash").renderCall({ i: "Run it", command: "cfg" }, theme, ctx({ toolCallId: "b", isPartial: true }));
		const out = r("read").renderCall({ path: "/a" }, theme, ctx({ toolCallId: "a", expanded: true }));
		expect(out.children[0]).toBeInstanceOf(Box);
		expect(lines(out.children[1])).toEqual(["  19:45:55 … bash Run it"]);
	});

	// pi gives a click on any line of a run to the leader's row, and the leader toggles only itself.
	// So the lines component maps the clicked line (local y) to its call and opens that call.
	const click = (y: number, o: object = {}) => ({ type: "click", button: "left", x: 0, y, width: 200, height: 2, ...o });
	const clickSetup = () => {
		const { r, store } = setup();
		const redraws: string[] = [];
		const a = ctx({ toolCallId: "a", durationMs: 5, invalidate: () => redraws.push("a") });
		const b = ctx({ toolCallId: "b", durationMs: 3, invalidate: () => redraws.push("b") });
		const leader = r("read").renderCall({ path: "/a" }, theme, a);
		r("bash").renderCall({ i: "Run it", command: "cfg" }, theme, b);
		redraws.length = 0;
		return { r, store, a, b, leader, redraws };
	};

	it("click on a follower's line opens that follower, not the leader", () => {
		const { r, b, leader, redraws } = clickSetup();
		expect(leader.handleMouse(click(1))).toEqual({ handled: true });
		expect(redraws).toContain("b");
		const card = r("bash").renderCall({ i: "Run it", command: "cfg" }, theme, b);
		expect(card).toBeInstanceOf(Box);
		r("bash").renderResult(res("done"), { isPartial: false, expanded: false }, theme, b);
		expect(card.children.map((t: any) => t.text)).toEqual(["Run it", 'call {"command":"cfg"}', "result done"]);
		expect(lines(leader)).toEqual(["  19:45:55 ✓ read /a 5ms"]);
	});

	it("a click on the opened card (pi toggles that row) closes it again", () => {
		const { r, b, leader } = clickSetup();
		leader.handleMouse(click(1));
		const out = r("bash").renderCall({ i: "Run it", command: "cfg" }, theme, { ...b, expanded: true });
		expect(out).not.toBeInstanceOf(Box);
		expect(out.children).toEqual([]);
		expect(lines(leader)).toHaveLength(2);
	});

	it("click on the leader's own line opens the leader", () => {
		const { r, a, leader, redraws } = clickSetup();
		expect(leader.handleMouse(click(0))).toEqual({ handled: true });
		expect(redraws).toContain("a");
		const out = r("read").renderCall({ path: "/a" }, theme, a);
		expect(out.children[0]).toBeInstanceOf(Box);
	});

	it("a pending call, a line past the end or a non-left click is not handled", () => {
		const { store, leader } = clickSetup();
		store.update("b", { status: "pending" }); // pi also ignores a click before the result
		expect(leader.handleMouse(click(1))).toBeUndefined();
		expect(leader.handleMouse(click(0, { button: "right" }))).toBeUndefined();
		expect(leader.handleMouse(click(0, { type: "press" }))).toBeUndefined();
		expect(leader.handleMouse(click(5))).toBeUndefined();
	});

	it("export: result pass expanded after a collapsed call pass returns the inner result itself", () => {
		const { r } = setup();
		const c = ctx({ toolCallId: "z", isPartial: true });
		r("grep").renderCall({ pattern: "p" }, theme, c);
		const out = r("grep").renderResult(res("hit"), { isPartial: false, expanded: true }, theme, { ...c, expanded: true });
		expect(out.text).toBe("result hit");
	});
});
