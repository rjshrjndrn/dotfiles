import { describe, expect, it, vi } from "vitest";
import { btwPrompt } from "../omp-lib/btw.ts";
import { btwModule } from "../omp-lib/btw-module.ts";

/**
 * The /btw module as pi drives it:
 * - /btw <q> streams a side answer from the main model into a widget. The request is the
 *   context main last sent (context_with_system), the messages since (message_end), the question.
 * - Without a captured context (fresh resume) it builds the context from the session branch.
 * - /btw alone, or a new question, cancels the running answer; a cancelled answer writes nothing.
 * - alt+i sends the answer's <inject> block to main: a steer while main works, a prompt when idle.
 * The side answer never goes into the session. Subagent children get nothing.
 */

const sys = { role: "system", content: "prompt" };
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const reply = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });

/** A stream the test pushes events into. */
function fakeStream() {
	const events: any[] = [];
	let wake: (() => void) | undefined;
	let ended = false;
	const push = (e: any) => { events.push(e); wake?.(); };
	return {
		push,
		end: () => { ended = true; wake?.(); },
		stream: {
			async *[Symbol.asyncIterator]() {
				while (true) {
					if (events.length) { yield events.shift(); continue; }
					if (ended) return;
					await new Promise<void>((r) => (wake = r));
				}
			},
		},
	};
}
const tick = () => new Promise((r) => setTimeout(r, 0));

function load(env: Record<string, string> = {}) {
	const handlers: Record<string, Function> = {};
	const commands: Record<string, any> = {};
	const shortcuts: Record<string, any> = {};
	const pi = {
		on: (e: string, h: Function) => (handlers[e] = h),
		registerCommand: (n: string, c: any) => (commands[n] = c),
		registerShortcut: (k: string, s: any) => (shortcuts[k] = s),
		sendUserMessage: vi.fn(),
	};
	const deps = {
		truncateToWidth: (s: string, w: number) => s.slice(0, w),
		wrapTextWithAnsi: (s: string) => [s],
		buildSessionContext: vi.fn(() => ({ messages: [user("from branch")] })),
		convertToLlm: vi.fn((m: any[]) => m.filter((x) => x.role !== "custom")),
	};
	btwModule(pi as any, deps, env);
	const streams: ReturnType<typeof fakeStream>[] = [];
	const streamSimple = vi.fn(() => {
		const s = fakeStream();
		streams.push(s);
		return s.stream;
	});
	let widget: any;
	const tui = { requestRender: vi.fn(), terminal: { rows: 40 } };
	let idle = false;
	const ctx: any = {
		hasUI: true,
		model: { id: "m" },
		thinkingLevel: "high",
		isIdle: () => idle,
		getSystemPrompt: () => "sys prompt",
		modelRegistry: { streamSimple },
		sessionManager: { getEntries: () => ["e"], getLeafId: () => "leaf", getSessionId: () => "sid" },
		ui: { setWidget: (_k: string, f: any) => (widget = f && f(tui, { fg: (_c: string, s: string) => s, bold: (s: string) => s })), notify: vi.fn() },
	};
	const ask = (q: string) => commands.btw.handler(q, ctx);
	return {
		handlers, commands, shortcuts, pi, ctx, deps, streams, streamSimple, ask,
		setIdle: (v: boolean) => (idle = v),
		start: () => handlers.session_start({}, ctx),
		lines: () => widget?.render(80) ?? [],
		delta: (i: number, d: string) => streams[i].push({ type: "text_delta", delta: d }),
		finish: (i: number) => { streams[i].push({ type: "done", message: {} }); streams[i].end(); },
	};
}

describe("btw module", () => {
	it("a subagent child gets nothing", () => {
		const m = load({ PI_SUBAGENT: "1" });
		expect([Object.keys(m.handlers), Object.keys(m.commands), Object.keys(m.shortcuts)]).toEqual([[], [], []]);
	});

	it("asks the main model with the sent context, the messages since, and the question", async () => {
		const m = load();
		m.start();
		expect(m.handlers.context_with_system({ messages: [sys, user("a")] }, m.ctx)).toBeUndefined();
		m.handlers.message_end({ message: reply("b") }, m.ctx);
		await m.ask("why?");
		const [model, context, opts] = m.streamSimple.mock.calls[0] as any[];
		expect(model).toBe(m.ctx.model);
		expect(context.systemPrompt).toBeUndefined(); // the sent context has its own system message
		expect(context.messages.map((x: any) => x.role)).toEqual(["system", "user", "assistant", "user"]);
		expect(context.messages[3].content[0].text).toBe(btwPrompt("why?"));
		expect(opts).toMatchObject({ reasoning: "high", sessionId: "sid" });
		expect(opts.signal).toBeInstanceOf(AbortSignal);
	});

	it("a new context_with_system resets the messages since", async () => {
		const m = load();
		m.start();
		m.handlers.context_with_system({ messages: [sys, user("a")] }, m.ctx);
		m.handlers.message_end({ message: reply("b") }, m.ctx);
		m.handlers.context_with_system({ messages: [sys, user("a"), reply("b"), user("c")] }, m.ctx);
		await m.ask("q");
		expect((m.streamSimple.mock.calls[0] as any[])[1].messages).toHaveLength(5);
	});

	it("without a sent context it uses the branch and the system prompt", async () => {
		const m = load();
		m.start();
		m.ctx.thinkingLevel = "off";
		await m.ask("q");
		const [, context, opts] = m.streamSimple.mock.calls[0] as any[];
		expect(m.deps.buildSessionContext).toHaveBeenCalledWith(["e"], "leaf");
		expect(context.systemPrompt).toBe("sys prompt");
		expect(context.messages.map((x: any) => x.content[0].text)).toEqual(["from branch", btwPrompt("q")]);
		expect(opts.reasoning).toBeUndefined();
	});

	it("a branch move (session_tree) drops the sent context: the branch is the truth again", async () => {
		const m = load();
		m.start();
		m.handlers.context_with_system({ messages: [sys, user("a")] }, m.ctx);
		m.handlers.session_tree({}, m.ctx);
		await m.ask("q");
		expect(m.deps.buildSessionContext).toHaveBeenCalled();
	});

	it("streams the answer into the widget, then marks it done", async () => {
		const m = load();
		m.start();
		await m.ask("why?");
		m.delta(0, "Because ");
		m.delta(0, "X.");
		await tick();
		expect(m.lines()).toEqual([" BTW why? …", " Because X.", " /btw closes"]);
		m.finish(0);
		await tick();
		expect(m.lines()[0]).toBe(" BTW why?");
	});

	it("an error event shows the error", async () => {
		const m = load();
		m.start();
		await m.ask("q");
		m.streams[0].push({ type: "error", error: { errorMessage: "401 bad key" } });
		m.streams[0].end();
		await tick();
		expect(m.lines()).toContain(" error: 401 bad key");
	});

	it("a new question cancels the old one; late text of the old one is dropped", async () => {
		const m = load();
		m.start();
		await m.ask("one");
		const first = (m.streamSimple.mock.calls[0] as any[])[2].signal as AbortSignal;
		await m.ask("two");
		expect(first.aborted).toBe(true);
		m.delta(0, "old");
		m.delta(1, "new");
		await tick();
		expect(m.lines()).toEqual([" BTW two …", " new", " /btw closes"]);
	});

	it("a question after a done answer is a follow-up: the earlier turn is replayed and shown", async () => {
		const m = load();
		m.start();
		await m.ask("one");
		const answer = { role: "assistant", content: [{ type: "text", text: "a" }], provider: "p" };
		m.delta(0, "a");
		m.streams[0].push({ type: "done", message: answer });
		m.streams[0].end();
		await tick();
		await m.ask("two");
		const msgs = (m.streamSimple.mock.calls[1] as any[])[1].messages;
		expect(msgs.slice(-3)).toEqual([
			expect.objectContaining({ role: "user", content: [{ type: "text", text: btwPrompt("one") }] }),
			answer,
			expect.objectContaining({ role: "user", content: [{ type: "text", text: btwPrompt("two") }] }),
		]);
		expect(m.lines()).toEqual([" BTW one", " BTW two …", " /btw closes"]);
	});

	it("an unfinished or failed turn is not kept for the follow-up", async () => {
		const m = load();
		m.start();
		await m.ask("one");
		await m.ask("two");
		m.streams[1].push({ type: "error", error: { errorMessage: "x" } });
		m.streams[1].end();
		await tick();
		await m.ask("three");
		expect((m.streamSimple.mock.calls[2] as any[])[1].messages.map((x: any) => x.content[0].text)).toEqual(["from branch", btwPrompt("three")]);
	});

	it("/btw alone ends the topic: the next question starts fresh", async () => {
		const m = load();
		m.start();
		await m.ask("one");
		m.finish(0);
		await tick();
		await m.ask("");
		await m.ask("two");
		expect((m.streamSimple.mock.calls[1] as any[])[1].messages).toHaveLength(2);
	});

	it("/btw alone cancels and closes the widget", async () => {
		const m = load();
		m.start();
		await m.ask("q");
		await m.ask("  ");
		expect((m.streamSimple.mock.calls[0] as any[])[2].signal.aborted).toBe(true);
		expect(m.lines()).toEqual([]);
	});

	it("no model: a notice, no call", async () => {
		const m = load();
		m.start();
		m.ctx.model = undefined;
		await m.ask("q");
		expect(m.streamSimple).not.toHaveBeenCalled();
		expect(m.ctx.ui.notify).toHaveBeenCalledWith("/btw: no model", "error");
	});

	it("alt+i steers a working main with the <inject> text one time; an idle main gets a prompt", async () => {
		const m = load();
		m.start();
		await m.ask("q");
		m.delta(0, "Yes.\n<inject>Use B.</inject>");
		m.finish(0);
		await tick();
		await m.shortcuts["alt+i"].handler(m.ctx);
		await m.shortcuts["alt+i"].handler(m.ctx);
		expect(m.pi.sendUserMessage.mock.calls).toEqual([["Use B.", { deliverAs: "steer" }]]);
		expect(m.lines().at(-1)).toBe(" steer sent · /btw closes");

		await m.ask("again");
		m.delta(1, "<inject>Use C.</inject>");
		m.finish(1);
		await tick();
		m.setIdle(true);
		await m.shortcuts["alt+i"].handler(m.ctx);
		expect(m.pi.sendUserMessage.mock.calls[1]).toEqual(["Use C."]);
	});

	it("alt+i without a finished <inject> sends nothing", async () => {
		const m = load();
		m.start();
		await m.shortcuts["alt+i"].handler(m.ctx);
		await m.ask("q");
		m.delta(0, "<inject>half");
		await tick();
		await m.shortcuts["alt+i"].handler(m.ctx);
		expect(m.pi.sendUserMessage).not.toHaveBeenCalled();
	});
});
