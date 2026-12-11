/**
 * File precheck warnings go into the edit/write tool result, not into
 * the <acm-context> block. The block sits in the first user message, so
 * changing it after every edit re-wrote the whole prompt cache.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn(() => 0) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
vi.mock("@sinclair/typebox", () => ({
  Type: {
    Object: vi.fn(() => ({})), String: vi.fn(() => ({})), Number: vi.fn(() => ({})),
    Optional: vi.fn((x: any) => x), Array: vi.fn(() => ({})), Union: vi.fn(() => ({})),
    Literal: vi.fn(() => ({})), Boolean: vi.fn(() => ({})),
  },
}));

const PRECHECK = "⚠ src/a.ts: 3 prior edit(s) across session(s): s1";
vi.mock("../acm-lib/project-memory-bridge.ts", () => ({
  ProjectMemoryBridge: class {
    isReady() { return true; }
    setWorktreeRoot() {}
    async onSessionStart() {}
    async onSessionShutdown() {}
    async onTurnEnd() {}
    async getStats() { return { sessions: 0, events: 0 }; }
    async formatSessionBriefing() { return ""; }
    async formatFilePrecheck(f: string) { return f === "src/a.ts" ? PRECHECK : ""; }
  },
}));

import registerExtension, { discoverLocalTools } from "../extensions/acm.ts";
import { _resetState } from "../acm-lib/state.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

const handlers: Record<string, Function> = {};
const ctx = (messages: any[] = []) => ({
  sessionManager: {
    getBranch: () => messages.map((m, i) => ({ type: "message", id: `e${i}`, message: m })),
    getEntries: () => [],
    getSessionDir: () => join(tmpdir(), `acm-precheck-${process.pid}`),
  },
  ui: { notify: vi.fn(), setStatus: vi.fn() },
  getContextUsage: () => ({ percent: 10 }),
});

beforeAll(() => {
  registerExtension({
    on: vi.fn((e: string, h: Function) => { handlers[e] = h; }),
    appendEntry: vi.fn(),
    registerTool: vi.fn(),
    registerCommand: vi.fn(),
  });
});

beforeEach(() => {
  _resetState();
  discoverLocalTools([{ name: "edit" }, { name: "write" }, { name: "bash" }, { name: "web_fetch" }], { cacheTools: ["web_fetch"] });
});

const editResult = (path: string) => handlers["tool_result"]({
  toolName: "edit", toolCallId: "tc-e", input: { path },
  content: [{ type: "text", text: "Edited." }],
}, ctx());

describe("file precheck", () => {
  it("appends the precheck to an edit result", async () => {
    const out = await editResult("src/a.ts");
    const text = out.content.map((b: any) => b.text).join("\n");
    expect(text).toContain("Edited.");
    expect(text).toContain(PRECHECK);
  });

  it("leaves an edit result alone when there is no precheck", async () => {
    expect(await editResult("src/other.ts")).toBeUndefined();
  });

  it("keeps the precheck out of the acm-context block after an edit turn", async () => {
    await handlers["turn_end"]({
      turnIndex: 0,
      message: { content: [{ type: "toolCall", id: "tc-e", name: "edit", arguments: { path: "src/a.ts" } }] },
      toolResults: [{ toolName: "edit", toolCallId: "tc-e", input: { path: "src/a.ts" } }],
    }, ctx());
    const msgs = [{ role: "user", content: "edit it" }];
    const out = handlers["context_with_system"]({ messages: msgs }, ctx(msgs)).messages;
    expect(JSON.stringify(out[0])).not.toContain("prior edit");
  });
});
