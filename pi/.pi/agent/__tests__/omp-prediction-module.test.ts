import { describe, expect, it, vi } from "vitest";
import { PREDICTION_MODEL, predictionModule, TIMEOUT_MS } from "../omp-lib/prediction-module.ts";

/**
 * OMP prediction module glue: pi events -> PredictionController -> small model.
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
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("predictionModule", () => {
	// Fable N4: p50 is 0.6 s, p90 0.8 s; a guess after 5 s comes too late to help.
	it("gives up after 5 s", () => {
		expect(TIMEOUT_MS).toBe(5000);
	});

	it("registers nothing in a subagent child", () => {
		const pi = fakePi();
		expect(predictionModule(pi as any, deps, { PI_SUBAGENT: "1" })).toBeUndefined();
		expect(pi.handlers.size).toBe(0);
	});

	it("asks the small model after a normal turn and shows the reply", async () => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx();
		pi.emit("agent_settled", { aborted: false }, f.ctx);
		expect(f.find).toHaveBeenCalledWith(PREDICTION_MODEL.provider, PREDICTION_MODEL.id);
		expect(PREDICTION_MODEL).toEqual({ provider: "anthropic", id: "claude-haiku-5-5" });
		expect(f.streamSimple).toHaveBeenCalledTimes(1);
		const [model, req, opts] = f.streamSimple.mock.calls[0];
		expect(model).toEqual({ id: "haiku" });
		expect(req.messages[0].content[0].text).toContain("I recommend O1.");
		expect(opts.maxTokens).toBe(100);
		expect(opts.signal).toBeInstanceOf(AbortSignal);
		expect(opts.reasoning).toBeUndefined(); // F30: thinking on eats the token cap
		await flush();
		expect(mod.text()).toBe("go with O1");
	});

	it.each([
		["not the TUI", { mode: "print" }, false],
		["stopped with Esc", {}, true],
		["text in the input box", { editorText: "x" }, false],
		["no finished reply", { branch: branch.slice(0, 1) }, false],
		["model not available", { model: undefined }, false],
	])("makes no call: %s", async (_label, over, aborted) => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx(over as any);
		pi.emit("agent_settled", { aborted }, f.ctx);
		expect(f.streamSimple).not.toHaveBeenCalled();
		await flush();
		expect(mod.text()).toBeUndefined();
	});

	// Fable R11: a cut or failed result can hold partial text.
	it.each(["length", "error", "aborted"])("shows nothing when the result stops with %s", async (stopReason) => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx({ stopReason, reply: "go with O" });
		pi.emit("agent_settled", { aborted: false }, f.ctx);
		await flush();
		expect(mod.text()).toBeUndefined();
	});

	it.each(["agent_start", "session_start", "session_tree", "session_compact", "session_shutdown"])("%s clears the prediction", async (event) => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, deps, {})!;
		const f = fakeCtx();
		pi.emit("agent_settled", { aborted: false }, f.ctx);
		await flush();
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
			pi.emit("agent_settled", { aborted: false }, f.ctx);
			await flush();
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
