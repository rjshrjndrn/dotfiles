/**
 * Prompt-cache stability: ACM must not change bytes that an earlier
 * request already sent. Anthropic caches a byte prefix, so a change in
 * an old message re-writes the cache from that message onward.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn(() => 0) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
vi.mock("@sinclair/typebox", () => ({
  Type: {
    Object: vi.fn(() => ({})), String: vi.fn(() => ({})), Number: vi.fn(() => ({})),
    Optional: vi.fn((x: any) => x), Array: vi.fn(() => ({})), Union: vi.fn(() => ({})),
    Literal: vi.fn(() => ({})), Boolean: vi.fn(() => ({})),
  },
}));

import registerExtension, { discoverLocalTools } from "../extensions/acm.ts";
import { _resetState, clearSet, pinnedSet } from "../acm-lib/state.ts";
import { buildAcmContext } from "../acm-lib/acm-context.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const sessionDir = join(tmpdir(), `acm-prefix-stable-${process.pid}`);
const handlers: Record<string, Function> = {};

const user = (t: string) => ({ role: "user", content: t });
const callMsg = (id: string, name: string) => ({
  role: "assistant",
  content: [{ type: "toolCall", id, name, arguments: { url: "https://x" } }],
});
const result = (id: string, name: string, text: string) => ({
  role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }],
});

function ctxFor(messages: any[]) {
  const branch = messages.map((m, i) => ({ type: "message", id: `e${i}`, message: m }));
  return {
    sessionManager: {
      getBranch: () => branch,
      getEntries: () => [],
      getSessionDir: () => sessionDir,
    },
    ui: { notify: vi.fn(), setStatus: vi.fn() },
    getContextUsage: () => ({ percent: 10 }),
  };
}

/** Run the context hook on a fresh copy and return the outgoing messages. */
function send(messages: any[]): any[] {
  const copy = structuredClone(messages);
  return handlers["context"]({ messages: copy }, ctxFor(copy)).messages;
}

const firstUserBytes = (msgs: any[]) => JSON.stringify(msgs.find((m) => m.role === "user"));

beforeAll(() => {
  registerExtension({
    on: vi.fn((event: string, h: Function) => { handlers[event] = h; }),
    appendEntry: vi.fn(),
    registerTool: vi.fn(),
    registerCommand: vi.fn(),
  });
});

beforeEach(() => {
  _resetState();
  discoverLocalTools([{ name: "Read" }, { name: "Bash" }, { name: "web_fetch" }], { cacheTools: ["web_fetch"] });
  rmSync(sessionDir, { recursive: true, force: true });
});

afterAll(() => rmSync(sessionDir, { recursive: true, force: true }));

describe("buildAcmContext", () => {
  it("holds no counters", () => {
    const text = buildAcmContext({ sliding: false, briefing: "" });
    expect(text).toContain("<acm-context>");
    expect(text).not.toMatch(/\d+ (tool results cleared|cached to disk|pinned)/);
  });

  it("does not claim acm_recall returns paths only", () => {
    expect(buildAcmContext({ sliding: false, briefing: "" })).not.toContain("paths only");
  });

  it("adds the slide hint only when sliding", () => {
    expect(buildAcmContext({ sliding: true, briefing: "" })).toContain("slid away");
    expect(buildAcmContext({ sliding: false, briefing: "" })).not.toContain("slid away");
  });

  it("includes the briefing", () => {
    expect(buildAcmContext({ sliding: false, briefing: "BRIEF-X" })).toContain("BRIEF-X");
  });
});

describe("context hook: first user message is stable", () => {
  it("injects the block from request 1, with no ACM state", () => {
    const out = send([user("hello")]);
    expect(firstUserBytes(out)).toContain("<acm-context>");
  });

  it("does not change when a result is intercepted mid-turn", async () => {
    const turn = [user("fetch it")];
    const before = firstUserBytes(send(turn));

    const stub = await handlers["tool_result"]({
      toolName: "web_fetch", toolCallId: "tc1", input: { url: "https://x" },
      content: [{ type: "text", text: "page\n" + "x".repeat(20000) }],
    }, ctxFor(turn));
    expect(stub.content[0].text).toMatch(/^\[cached:/);

    const after = firstUserBytes(send([...turn, callMsg("tc1", "web_fetch"), result("tc1", "web_fetch", stub.content[0].text)]));
    expect(after).toBe(before);
  });

  it("does not change when clear and pin counts change", () => {
    const turn = [
      user("go"),
      callMsg("tc-a", "Bash"), result("tc-a", "Bash", "a"),
      callMsg("tc-b", "Bash"), result("tc-b", "Bash", "b"),
    ];
    clearSet.add("tc-a");
    const before = firstUserBytes(send(turn));
    expect(before).toContain("<acm-context>");
    clearSet.add("tc-b");
    pinnedSet.add("e-other");
    expect(firstUserBytes(send(turn))).toBe(before);
  });

  it("does not change when a tool result contains the words 'slid away'", () => {
    const turn = [user("grep it")];
    const before = firstUserBytes(send(turn));
    const after = firstUserBytes(send([...turn, callMsg("tc2", "Bash"), result("tc2", "Bash", "the text was slid away here")]));
    expect(after).toBe(before);
  });
});

describe("context hook: short sessions keep all turns", () => {
  // With <= recentTurns user messages every turn is "recent". Nothing may
  // be cleared or stripped, or the early prompt is re-written each turn.
  const think = (t: string) => ({
    role: "assistant",
    content: [{ type: "thinking", thinking: "deep" }, { type: "text", text: t }],
  });

  it("does not clear turn-1 results at user message 2", () => {
    const msgs = [
      user("read it"), callMsg("tc1", "Read"), result("tc1", "Read", "file body"),
      think("done"), user("next"),
    ];
    const out = send(msgs);
    expect(clearSet.has("tc1")).toBe(false);
    expect(JSON.stringify(out)).toContain("file body");
  });

  it("does not strip thinking while there are 3 user messages", () => {
    const msgs = [user("one"), think("a"), user("two"), think("b"), user("three")];
    const out = send(msgs);
    const thinking = out.filter((m: any) => m.role === "assistant")
      .flatMap((m: any) => m.content).filter((b: any) => b.type === "thinking");
    expect(thinking.length).toBe(2);
  });
});

describe("context hook: intercepted stubs are frozen", () => {
  // An intercepted result already holds a [cached: path] stub. Rewriting it
  // to [cleared:] later changed old bytes and lost the path to the content.
  const stub = "[cached: /tmp/x/.acm/cache/web_fetch-tc1.md | web_fetch | a b c]\n---preview---\nbody";

  it("keeps the cached stub bytes after the result is auto-cleared", () => {
    const msgs: any[] = [user("fetch"), callMsg("tc1", "web_fetch"), result("tc1", "web_fetch", stub)];
    for (let i = 0; i < 4; i++) msgs.push(user(`pad ${i}`), { role: "assistant", content: [{ type: "text", text: "ok" }] });
    const out = send(msgs);
    expect(clearSet.has("tc1")).toBe(true);
    const tr = out.find((m: any) => m.toolCallId === "tc1");
    expect(tr.content).toEqual([{ type: "text", text: stub }]);
  });
});

describe("context hook: the recent window moves in steps", () => {
  // The window used to move one turn per user message, so each new user
  // message cleared one more turn and stripped its thinking in the middle
  // of the prompt (80% of the prompt re-written per turn).
  function turn(i: number): any[] {
    return [
      user(`task ${i}`),
      { role: "assistant", content: [{ type: "thinking", thinking: `t${i}` }, { type: "toolCall", id: `tc${i}`, name: "Read", arguments: { path: `/f${i}` } }] },
      result(`tc${i}`, "Read", `body ${i} `.repeat(300)),
      { role: "assistant", content: [{ type: "text", text: `done ${i}` }] },
    ];
  }
  const session = (n: number) => Array.from({ length: n }, (_, i) => turn(i)).flat();

  it("keeps the earlier prompt bytes for the next 3 user messages after a move", () => {
    const at5 = send(session(5));
    for (const n of [6, 7, 8]) {
      const out = send(session(n));
      expect(JSON.stringify(out.slice(0, at5.length))).toBe(JSON.stringify(at5));
    }
  });

  it("still clears turn 1 at user message 5", () => {
    send(session(5));
    expect(clearSet.has("tc0")).toBe(true);
    expect(clearSet.has("tc1")).toBe(false);
  });
});
