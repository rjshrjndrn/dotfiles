import { describe, expect, it, vi } from "vitest";
import { PREDICTION_MODEL, predictionModule } from "../omp-lib/prediction-module.ts";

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

const entry = (id: string, message: any) => ({ type: "message", id, message });
const branch = [
	entry("u1", { role: "user", content: [{ type: "text", text: "plan it" }] }),
	entry("a1", { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "O1 or O2? I recommend O1." }] }),
];

function fakeCtx(over: Partial<{ mode: string; editorText: string; idle: boolean; pending: boolean; branch: any[]; model: any; reply: string }> = {}) {
	const o = { mode: "tui", editorText: "", idle: true, pending: false, branch, model: { id: "haiku" }, reply: "go with O1", ...over };
	const streamSimple = vi.fn((_model: any, _req: any, _opts: any) => ({
		result: async () => ({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: o.reply }] }),
	}));
	const find = vi.fn(() => o.model);
	return {
		streamSimple,
		find,
		ctx: {
			mode: o.mode,
			hasUI: o.mode === "tui",
			ui: { getEditorText: () => o.editorText },
			isIdle: () => o.idle,
			hasPendingMessages: () => o.pending,
			sessionManager: { getBranch: () => o.branch },
			modelRegistry: { find, streamSimple },
		},
	};
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("predictionModule", () => {
	it("registers nothing in a subagent child", () => {
		const pi = fakePi();
		expect(predictionModule(pi as any, { PI_SUBAGENT: "1" })).toBeUndefined();
		expect(pi.handlers.size).toBe(0);
	});

	it("asks the small model after a normal turn and shows the reply", async () => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, {})!;
		const onChange = vi.fn();
		mod.onChange(onChange);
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
		expect(onChange).toHaveBeenCalled();
	});

	it.each([
		["not the TUI", { mode: "print" }, false],
		["stopped with Esc", {}, true],
		["text in the input box", { editorText: "x" }, false],
		["no finished reply", { branch: branch.slice(0, 1) }, false],
		["model not available", { model: undefined }, false],
	])("makes no call: %s", async (_label, over, aborted) => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, {})!;
		const f = fakeCtx(over as any);
		pi.emit("agent_settled", { aborted }, f.ctx);
		expect(f.streamSimple).not.toHaveBeenCalled();
		await flush();
		expect(mod.text()).toBeUndefined();
	});

	it.each(["agent_start", "session_start", "session_tree", "session_compact", "session_shutdown"])("%s clears the prediction", async (event) => {
		const pi = fakePi();
		const mod = predictionModule(pi as any, {})!;
		const f = fakeCtx();
		pi.emit("agent_settled", { aborted: false }, f.ctx);
		await flush();
		expect(mod.text()).toBe("go with O1");
		pi.emit(event, { type: event }, f.ctx);
		expect(mod.text()).toBeUndefined();
	});
});
