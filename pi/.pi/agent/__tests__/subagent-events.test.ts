import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
// pi gives these packages at run time; the test needs only the shapes.
vi.mock("typebox", () => ({ Type: new Proxy({}, { get: () => () => ({}) }) }));
vi.mock("@earendil-works/pi-ai", () => ({ StringEnum: () => ({}) }));
vi.mock("@earendil-works/pi-coding-agent", () => ({ getMarkdownTheme: () => ({}) }));
vi.mock("@earendil-works/pi-tui", () => ({ Markdown: class {}, truncateToWidth: (s: string) => s, visibleWidth: (s: string) => s.length }));
import subagent from "../extensions/subagent.ts";

/**
 * The subagent list for other extensions (the pi web view, through pi-tap).
 *
 * Rule: at each change of the list (start, each child tool call, end, and the
 * input that hides finished children), the extension emits "subagents:list"
 * on pi.events with the list that the TUI widget shows. JSON only.
 */

const argv1 = process.argv[1];
afterEach(() => { process.argv[1] = argv1; });

function setup() {
  // getPiInvocation runs `node <argv[1]> ...`: a fake child that prints one answer.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sub-ev-"));
  const child = path.join(dir, "child.mjs");
  const msg = { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "ok" }], usage: { input: 1, output: 1, cost: { total: 0 } }, stopReason: "stop" } };
  fs.writeFileSync(child, `console.log(${JSON.stringify(JSON.stringify(msg))}); setTimeout(() => {}, 50);`);
  process.argv[1] = child;
  const handlers: Record<string, Function> = {};
  const tools: Record<string, any> = {};
  const emits: any[] = [];
  const pi = {
    on: (e: string, h: Function) => (handlers[e] = h),
    registerTool: (t: any) => (tools[t.name] = t),
    registerMessageRenderer: () => {},
    sendMessage: vi.fn(),
    events: { emit: (name: string, data: unknown) => emits.push({ name, data: JSON.parse(JSON.stringify(data)) }), on: () => {} },
  };
  subagent(pi as any);
  const ctx = {
    hasUI: true, cwd: dir, model: { provider: "p", id: "m" }, thinkingLevel: "off",
    ui: { setWidget: () => {}, notify: () => {} },
    sessionManager: { getSessionId: () => "s1", getSessionFile: () => undefined },
  };
  handlers.session_start({}, ctx);
  return { handlers, tools, emits, ctx };
}

describe("subagents:list on pi.events", () => {
  it("emits the list at start and at the end of a child", async () => {
    const t = setup();
    await t.tools.subagent.execute("c1", { task: "review X", wait: true, session: "none" }, undefined, undefined, t.ctx);
    const lists = t.emits.filter((e) => e.name === "subagents:list").map((e) => e.data);
    expect(lists[0]).toHaveLength(1);
    expect(lists[0][0]).toMatchObject({ task: "review X", state: "running", model: "p/m" });
    expect(lists.at(-1)[0].state).not.toBe("running");
  });

  it("an input hides finished children, as in the TUI widget", async () => {
    const t = setup();
    await t.tools.subagent.execute("c1", { task: "r", wait: true, session: "none" }, undefined, undefined, t.ctx);
    t.handlers.input({}, t.ctx);
    expect(t.emits.at(-1)).toEqual({ name: "subagents:list", data: [] });
  });
});
