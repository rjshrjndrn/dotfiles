/**
 * ACM runs on context_with_system, not context.
 *
 * When a `context` handler returns a changed list, pi folds every system
 * message into one new head. A system section change mid-session (pi
 * appends it as a system message) then re-wrote the whole prompt cache
 * instead of costing one small append. On context_with_system ACM sees the
 * system messages and must send them back unchanged, in place.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn((m: any) => JSON.stringify(m).length / 4) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
vi.mock("@sinclair/typebox", () => ({
  Type: {
    Object: vi.fn(() => ({})), String: vi.fn(() => ({})), Number: vi.fn(() => ({})),
    Optional: vi.fn((x: any) => x), Array: vi.fn(() => ({})), Union: vi.fn(() => ({})),
    Literal: vi.fn(() => ({})), Boolean: vi.fn(() => ({})),
  },
}));

import registerExtension, { discoverLocalTools } from "../extensions/acm.ts";
import { _resetState, clearSet, pinnedSet, pinnedContentStore, setActiveSlide } from "../acm-lib/state.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { project } from "./helpers/pi-projection.ts";

const handlers: Record<string, Function> = {};
const tools: Record<string, Function> = {};
beforeAll(() => {
  registerExtension({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    appendEntry: vi.fn(), registerCommand: vi.fn(),
    registerTool: vi.fn((t: any) => { tools[t.name] = t.execute; }),
  });
});
beforeEach(() => { _resetState(); discoverLocalTools([{ name: "bash" }], {}); });

/** A session as pi 1.9.0 stores it, and the list pi gives the hook. */
function session() {
  const entries: any[] = [];
  const add = (e: any) => { entries.push({ id: `e${entries.length}`, ...e }); };
  const msg = (m: any) => add({ type: "message", message: m });
  msg({ role: "system", content: "", sections: { preamble: "P", cwd: "/x" } });
  msg({ role: "user", content: "start" });
  add({ type: "custom_message", customType: "nudge", content: "name it", display: false });
  let n = 0;
  const tool = () => {
    const id = `tc${n++}`;
    msg({ role: "assistant", content: [{ type: "thinking", thinking: "t" }, { type: "toolCall", id, name: "bash", arguments: {} }] });
    msg({ role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text: `out ${id} `.repeat(100) }] });
  };
  tool();
  for (let u = 0; u < 5; u++) {
    if (u === 2) msg({ role: "system", content: "", sections: { probe: "<probe>v1</probe>" } });
    msg({ role: "user", content: `user ${u}` });
    tool();
  }
  const messages = entries.map((e) =>
    e.type === "custom_message"
      ? { role: "custom", customType: e.customType, content: e.content, display: e.display, timestamp: 1 }
      : e.message);
  return { entries, messages };
}

function ctx(entries: any[]) {
  return {
    sessionManager: {
      getBranch: () => entries, getEntries: () => entries, buildContextEntries: () => entries,
      buildSessionProjection: () => project(entries),
      getSessionDir: () => join(tmpdir(), `acm-cws-${process.pid}`),
    },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
    getContextUsage: () => ({ percent: 10 }),
  };
}

const run = (entries: any[], messages: any[]) =>
  handlers["context_with_system"]({ type: "context_with_system", messages: structuredClone(messages) }, ctx(entries)).messages;

const systemAt = (msgs: any[]) => msgs.flatMap((m, i) => (m.role === "system" ? [[i, JSON.stringify(m)]] : []));

describe("ACM on context_with_system", () => {
  it("registers on context_with_system and not on context", () => {
    expect(handlers["context_with_system"]).toBeTypeOf("function");
    expect(handlers["context"]).toBeUndefined();
  });

  it("keeps every system message byte-identical and in place", () => {
    const { entries, messages } = session();
    const out = run(entries, messages);
    expect(clearSet.size).toBeGreaterThan(0); // ACM still did its work
    expect(systemAt(out)).toEqual(systemAt(messages));
  });

  it("keeps a system message before the first user message in place when that message is not first", () => {
    const entries: any[] = [
      { id: "s0", type: "message", message: { role: "system", content: "", sections: { preamble: "P" } } },
      { id: "c0", type: "custom_message", customType: "x", content: "c", display: false },
      { id: "s1", type: "message", message: { role: "system", content: "", sections: { probe: "v1" } } },
      { id: "u0", type: "message", message: { role: "user", content: "start" } },
    ];
    const messages = [entries[0].message, { role: "custom", customType: "x", content: "c", display: false, timestamp: 1 }, entries[2].message, entries[3].message];
    const out = run(entries, messages);
    expect(out.map((m: any) => m.role)).toEqual(["system", "custom", "system", "user"]);
    expect(JSON.stringify(out[3])).toContain("<acm-context>");
  });

  it("puts pinned content after the leading system message", () => {
    const { entries, messages } = session();
    pinnedSet.add("gone1");
    pinnedContentStore.set("gone1", { content: "old pinned text", role: "user" } as any);
    const out = run(entries, messages);
    expect(out[0].role).toBe("system");
    expect(JSON.stringify(out[1])).toContain("old pinned text");
  });

  it("keeps the system messages before a slide cut, unchanged, in front of the summary", () => {
    const { entries, messages } = session();
    const cut = entries.findIndex((e) => e.message?.content === "user 3");
    setActiveSlide({ cutoffEntryId: entries[cut].id, summary: "S" });
    const out = run(entries, messages);
    const sysBefore = messages.slice(0, cut).filter((m: any) => m.role === "system").map((m: any) => JSON.stringify(m));
    expect(out.slice(0, sysBefore.length).map((m: any) => JSON.stringify(m))).toEqual(sysBefore);
    expect(JSON.stringify(out[sysBefore.length])).toContain("<summary>");
    expect(out[sysBefore.length + 1].content).toContain("user 3");
  });

  // Session 01a2a7e7: the old cut rule persisted a custom entry between a
  // toolCall and its results. Each request then got a 400.
  it("sends no tool_result without its tool_use after a stale slide cutoff", async () => {
    const m = (id: string, message: any) => ({ id, type: "message", message });
    const call = (id: string, ...tc: string[]) => m(id, { role: "assistant", content: tc.map((t) => ({ type: "toolCall", id: t, name: "bash", arguments: {} })) });
    const res = (id: string, tc: string) => m(id, { role: "toolResult", toolCallId: tc, toolName: "bash", content: [{ type: "text", text: id }] });
    const entries: any[] = [
      m("s0", { role: "system", content: "", sections: { preamble: "P" } }),
      m("u1", { role: "user", content: "start" }),
      call("a1", "t1", "t2"),
      { id: "k1", type: "custom", customType: "task-log", data: {} },
      res("r1", "t1"), res("r2", "t2"),
      call("a2", "t3"), res("r3", "t3"),
      m("u2", { role: "user", content: "continue" }),
    ];
    setActiveSlide({ cutoffEntryId: "k1", summary: "S" });
    const out = run(entries, project(entries).messages);
    const uses = new Set<string>();
    for (const msg of out) {
      if (msg.role === "assistant") for (const b of msg.content ?? []) if (b.type === "toolCall") uses.add(b.id);
      if (msg.role === "toolResult") expect(uses.has(msg.toolCallId), `orphan ${msg.toolCallId}`).toBe(true);
    }
    const map = (await tools["acm_map"]("m", {}, undefined, vi.fn(), ctx(entries))).content[0].text as string;
    expect(map).toMatch(/^a2\s+assistant/m);
    expect(map).toMatch(/^r3\s+toolResult/m);
  });

  it("maps tool results after a mid-session system message to their own entry ids", async () => {
    const { entries, messages } = session();
    run(entries, messages);
    const map = (await tools["acm_map"]("m", {}, undefined, vi.fn(), ctx(entries))).content[0].text as string;
    const last = entries[entries.length - 1];
    expect(map).toMatch(new RegExp(`^${last.id}\\s+toolResult`, "m"));
    expect(map).not.toMatch(/\bsystem\b/);
  });

  it("T8: maps the newest tool result to its own id after pi hid a failed reply", async () => {
    const { entries } = session();
    // pi retried after a network error and hid the failed reply.
    entries.push({ id: "fail", type: "message", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "ECONNRESET" } });
    entries.push({ id: "edit", type: "context_edit", targetId: "fail", replacement: null });
    entries.push({ id: "a-new", type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "tcN", name: "bash", arguments: {} }] } });
    entries.push({ id: "r-new", type: "message", message: { role: "toolResult", toolCallId: "tcN", toolName: "bash", content: [{ type: "text", text: "new" }] } });
    const hook = project(entries).messages;
    run(entries, hook);
    const map = (await tools["acm_map"]("m", {}, undefined, vi.fn(), ctx(entries))).content[0].text as string;
    expect(map).toMatch(/^r-new\s+toolResult/m);
    expect(map).toMatch(/^a-new\s+assistant/m);
    expect(map).not.toMatch(/^fail\s/m);
  });
});
