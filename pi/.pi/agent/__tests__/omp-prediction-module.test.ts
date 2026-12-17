import { describe, expect, it, vi } from "vitest";
import { predictionModule } from "../omp-lib/prediction-module.ts";
import { NEXT_RULE } from "../omp-lib/prediction.ts";

/**
 * OMP prediction module glue: pi events -> <next> tag -> ghost text.
 * A fake pi records the handlers; a fake ctx stands in for the session.
 */
function fakePi() {
	const handlers = new Map<string, ((e: any, ctx: any) => unknown)[]>();
	return {
		handlers,
		on(event: string, fn: (e: any, ctx: any) => unknown) {
			handlers.set(event, [...(handlers.get(event) ?? []), fn]);
		},
		emit(event: string, e: any, ctx: any) {
			for (const fn of handlers.get(event) ?? []) fn(e, ctx);
		},
		/** The result of the last handler that returned one. */
		async call(event: string, e: any, ctx: any) {
			let out: unknown;
			for (const fn of handlers.get(event) ?? []) out = (await fn(e, ctx)) ?? out;
			return out;
		},
	};
}

/** Plain-text fakes for pi-tui; CustomEditor stands in for pi's default editor. */
class FakeEditor {
	text = "";
	constructor(public args: any[]) {}
	getText() { return this.text; }
	getCursor() { return { line: 0, col: this.text.length }; }
	isShowingAutocomplete() { return false; }
	insertTextAtCursor(t: string) { this.text += t; }
	render(_w: number) { return [`${this.text}[ ]          `]; }
	handleInput(_d: string) {}
}
const deps = {
	CustomEditor: class extends FakeEditor { constructor(...args: any[]) { super(args); } },
	renderFakeCursor: (t: string) => `[${t}]`,
	visibleWidth: (s: string) => s.length,
	matchesKey: (d: string, k: string) => k === "tab" && d === "\t",
	dim: (s: string) => `<${s}>`,
};

const entry = (id: string, message: any) => ({ type: "message", id, message });
const branch = [
	entry("u1", { role: "user", content: [{ type: "text", text: "plan it" }] }),
	entry("a1", { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "O1 or O2? I recommend O1." }] }),
];

function fakeCtx(over: Partial<{ mode: string; editorText: string; idle: boolean; pending: boolean; branch: any[]; model: any; reply: string; stopReason: string; factory: any }> = {}) {
	const o = { mode: "tui", editorText: "", idle: true, pending: false, branch, model: { id: "haiku" }, reply: "go with O1", stopReason: "stop", factory: undefined as any, ...over };
	const ui = {
		factory: o.factory,
		getEditorText: () => o.editorText,
		getEditorComponent: () => ui.factory,
		setEditorComponent: vi.fn((f: any) => {
			ui.factory = f;
		}),
	};
	const streamSimple = vi.fn((_model: any, _req: any, _opts: any) => ({
		result: async () => ({ role: "assistant", stopReason: o.stopReason, content: [{ type: "text", text: o.reply }] }),
	}));
	const find = vi.fn(() => o.model);
	return {
		streamSimple,
		find,
		ui,
		ctx: {
			mode: o.mode,
			hasUI: o.mode === "tui",
			ui,
			isIdle: () => o.idle,
			hasPendingMessages: () => o.pending,
			sessionManager: { getBranch: () => o.branch },
			modelRegistry: { find, streamSimple },
		},
	};
}

describe("predictionModule", () => {
	const TAGGED = "O1 or O2? I recommend O1.\n\n<next>go with O1</next>";
	const reply = (text: string, extra: any[] = []) => ({ role: "assistant", stopReason: "stop", content: [{ type: "text", text }, ...extra] });
	/** One turn: the reply ends (message_end), then pi settles. */
	async function turn(pi: ReturnType<typeof fakePi>, ctx: any, text = TAGGED, aborted = false) {
		await pi.call("message_end", { message: reply(text) }, ctx);
		pi.emit("agent_settled", { aborted }, ctx);
	}

	it("registers nothing in a subagent child", () => {
		const pi = fakePi();
		expect(predictionModule(pi as any, deps, { PI_SUBAGENT: "1" })).toBeUndefined();
		expect(pi.handlers.size).toBe(0);
	});

	it("removes the tag from the reply and keeps the rest of the message", async () => {
		const pi = fakePi();
		predictionModule(pi as any, deps, {});
		const tool = { type: "toolCall", id: "t1", name: "read", arguments: {} };
		const msg = { ...reply(TAGGED, [tool]), usage: { output: 9 } };
		const out: any = await pi.call("message_end", { message: msg }, fakeCtx().ctx);
		expect(out.message).toEqual({ ...msg, content: [{ type: "text", text: "O1 or O2? I recommend O1." }, tool] });
	});

	it("reads only the last text block", async () => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx();
		const message = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: TAGGED }, { type: "text", text: "Last block." }] };
		expect(await pi.call("message_end", { message }, f.ctx)).toBeUndefined();
		pi.emit("agent_settled", { aborted: false }, f.ctx);
		expect(mod.text()).toBeUndefined();
	});

	it("removes the tag outside the TUI too (clean history)", async () => {
		const pi = fakePi();
		predictionModule(pi as any, deps, {});
		const out: any = await pi.call("message_end", { message: reply(TAGGED) }, fakeCtx({ mode: "print" }).ctx);
		expect(out.message.content[0].text).toBe("O1 or O2? I recommend O1.");
	});

	it.each([
		["a reply without a tag", reply("No tag.")],
		["a user message", { role: "user", content: [{ type: "text", text: "<next>x</next>" }] }],
	])("does not change %s", async (_label, message) => {
		const pi = fakePi();
		predictionModule(pi as any, deps, {});
		expect(await pi.call("message_end", { message }, fakeCtx().ctx)).toBeUndefined();
	});

	it("shows the tag text after a normal turn, with no model call", async () => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx();
		await turn(pi, f.ctx);
		expect(mod.text()).toBe("go with O1");
		expect(f.streamSimple).not.toHaveBeenCalled();
	});

	it.each([
		["not the TUI", { mode: "print" }, false],
		["stopped with Esc", {}, true],
		["text in the input box", { editorText: "x" }, false],
		["a queued message", { pending: true }, false],
		["not idle", { idle: false }, false],
	])("shows nothing: %s", async (_label, over, aborted) => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		await turn(pi, fakeCtx(over as any).ctx, TAGGED, aborted);
		expect(mod.text()).toBeUndefined();
	});

	it("shows nothing when the reply has no tag (Q16: no fallback)", async () => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx();
		await turn(pi, f.ctx, "No tag.");
		expect(mod.text()).toBeUndefined();
		expect(f.streamSimple).not.toHaveBeenCalled();
	});

	it("the last reply decides: a final reply without a tag hides an earlier tag", async () => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx();
		await pi.call("message_end", { message: reply(TAGGED) }, f.ctx);
		await turn(pi, f.ctx, "Final, no tag.");
		expect(mod.text()).toBeUndefined();
	});

	it("does not show a tag from an earlier turn", async () => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx();
		await pi.call("message_end", { message: reply(TAGGED) }, f.ctx);
		pi.emit("agent_start", {}, f.ctx);
		await turn(pi, f.ctx, "No tag.");
		expect(mod.text()).toBeUndefined();
	});

	it.each(["agent_start", "session_start", "session_tree", "session_compact", "session_shutdown"])("%s clears the prediction", async (event) => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx();
		await turn(pi, f.ctx);
		expect(mod.text()).toBe("go with O1");
		pi.emit(event, { type: event }, f.ctx);
		expect(mod.text()).toBeUndefined();
	});

	describe("ghost editor", () => {
		const tui = { requestRender: vi.fn() };
		const theme = { name: "theme" };
		const kb = { name: "kb" };

		it("session_start wraps the previous editor factory and keeps its editor object", async () => {
			const pi = fakePi();
			predictionModule(pi as any, deps, {});
			const made: FakeEditor[] = [];
			const prev = vi.fn((...args: any[]) => {
				const e = new FakeEditor(args);
				made.push(e);
				return e;
			});
			const f = fakeCtx({ factory: prev });
			pi.emit("session_start", {}, f.ctx);
			expect(f.ui.setEditorComponent).toHaveBeenCalledTimes(1);
			const editor = f.ui.factory(tui, theme, kb);
			expect(prev).toHaveBeenCalledWith(tui, theme, kb);
			expect(editor).toBe(made[0]);
			expect(editor.render(10)).toEqual(["[ ]          "]);
			await pi.call("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Ok.\n<next>go with O1</next>" }] } }, f.ctx);
			pi.emit("agent_settled", { aborted: false }, f.ctx);
			expect(tui.requestRender).toHaveBeenCalled();
			expect(editor.render(20)[0]).toContain("[g]<o with O1>"); // geometry: omp-prediction-ghost.test.ts
		});

		it("uses CustomEditor when no factory is set", () => {
			const pi = fakePi();
			predictionModule(pi as any, deps, {});
			const f = fakeCtx();
			pi.emit("session_start", {}, f.ctx);
			const editor = f.ui.factory(tui, theme, kb);
			expect(editor).toBeInstanceOf(deps.CustomEditor);
			expect(editor.args).toEqual([tui, theme, kb]);
		});

		it("does not wrap its own factory again", () => {
			const pi = fakePi();
			predictionModule(pi as any, deps, {});
			const f = fakeCtx();
			pi.emit("session_start", {}, f.ctx);
			pi.emit("agent_settled", { aborted: false }, f.ctx);
			expect(f.ui.setEditorComponent).toHaveBeenCalledTimes(1);
		});

		it("agent_settled wraps again when another extension replaced the editor", () => {
			const pi = fakePi();
			predictionModule(pi as any, deps, {});
			const f = fakeCtx();
			pi.emit("session_start", {}, f.ctx);
			const other = vi.fn((...args: any[]) => new FakeEditor(args));
			f.ui.factory = other;
			pi.emit("agent_settled", { aborted: false }, f.ctx);
			expect(f.ui.setEditorComponent).toHaveBeenCalledTimes(2);
			f.ui.factory(tui, theme, kb);
			expect(other).toHaveBeenCalledWith(tui, theme, kb);
		});

		it("installs nothing outside the TUI", () => {
			const pi = fakePi();
			predictionModule(pi as any, deps, {});
			const f = fakeCtx({ mode: "print" });
			pi.emit("session_start", {}, f.ctx);
			pi.emit("agent_settled", { aborted: false }, f.ctx);
			expect(f.ui.setEditorComponent).not.toHaveBeenCalled();
		});
	});
});

/**
 * O17: the main agent writes the guess itself. The module adds one fixed rule to the
 * system prompt, only where an input box can show the ghost. The rule text never
 * changes, so the prompt cache breaks one time only, on the first turn.
 */
describe("next rule in the system prompt", () => {
	const base = "You are pi.";

	it("asks for one <next> line at the end of the final reply", () => {
		expect(NEXT_RULE).toContain("<next>X</next>");
		expect(NEXT_RULE).toMatch(/final reply/i);
		expect(NEXT_RULE).toMatch(/no tool calls/i);
		expect(NEXT_RULE).toMatch(/recommended an option/i);
		expect(NEXT_RULE).toMatch(/empty tag/i);
	});

	it("asks for max 80 chars", () => {
		expect(NEXT_RULE).toContain("max 80 chars");
	});

	// The rule rides in every request: keep it short (about 30 words, was about 75).
	it("stays under 40 words", () => {
		expect(NEXT_RULE.trim().split(/\s+/).length).toBeLessThanOrEqual(40);
	});

	// Spec: omp-lib/model/PromptChain.tla. A returned systemPrompt is a forced prompt, and
	// pi then drops the edits of later handlers (skill-filter). So the rule is a section.
	const turn = (sections?: Record<string, string>) => ({ systemPrompt: base, systemPromptOptions: { sections } });

	it("adds the rule as a section in the TUI, and returns no prompt", async () => {
		const pi = fakePi();
		predictionModule(pi as any, deps, {});
		const ev = turn({ hidden_skills: "x" });
		expect(await pi.call("before_agent_start", ev, fakeCtx().ctx)).toBeUndefined();
		expect(ev.systemPromptOptions.sections).toEqual({ hidden_skills: "x", next_message: NEXT_RULE.trim() });
	});

	it("makes the sections object when it is missing", async () => {
		const pi = fakePi();
		predictionModule(pi as any, deps, {});
		const ev = turn(undefined);
		await pi.call("before_agent_start", ev, fakeCtx().ctx);
		expect(ev.systemPromptOptions.sections).toEqual({ next_message: NEXT_RULE.trim() });
	});

	it("gives the same section on each turn", async () => {
		const pi = fakePi();
		predictionModule(pi as any, deps, {});
		const a = turn({});
		const b = turn({});
		await pi.call("before_agent_start", a, fakeCtx().ctx);
		await pi.call("before_agent_start", b, fakeCtx().ctx);
		expect(b.systemPromptOptions.sections).toEqual(a.systemPromptOptions.sections);
	});

	it.each(["print", "rpc", "json"])("adds no rule in %s mode (no input box)", async (mode) => {
		const pi = fakePi();
		predictionModule(pi as any, deps, {});
		const ev = turn({});
		expect(await pi.call("before_agent_start", ev, fakeCtx({ mode }).ctx)).toBeUndefined();
		expect(ev.systemPromptOptions.sections).toEqual({});
	});

	it("adds no rule in a subagent", () => {
		const pi = fakePi();
		predictionModule(pi as any, deps, { PI_SUBAGENT: "1" });
		expect(pi.handlers.get("before_agent_start")).toBeUndefined();
	});
});
