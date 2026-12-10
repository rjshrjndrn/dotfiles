/**
 * A failed graph insert must be tried again later. The id was marked as
 * synced before the write, so one SQLITE_BUSY lost the result for good.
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

let fail = true;
const inserted: string[] = [];
vi.mock("../acm-lib/graph.ts", async (orig) => ({
  ...(await orig<any>()),
  isGraphReady: () => true,
  insertToolResult: vi.fn(async (e: any) => {
    if (fail) throw new Error("SQLITE_BUSY");
    inserted.push(e.id);
  }),
  getGraphStats: vi.fn(async () => ({ toolResults: 0, filePaths: 0 })),
  getGraphSummary: vi.fn(async () => ({ toolResults: 0, filePaths: [] })),
}));

import registerExtension, { discoverLocalTools } from "../extensions/acm.ts";
import { _resetState, graphSyncedIds } from "../acm-lib/state.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tools: Record<string, Function> = {};
beforeAll(() => {
  registerExtension({
    on: vi.fn(), appendEntry: vi.fn(), registerCommand: vi.fn(),
    registerTool: vi.fn((t: any) => { tools[t.name] = t.execute; }),
  });
});
beforeEach(() => { _resetState(); discoverLocalTools([{ name: "Read" }], {}); inserted.length = 0; });

function branchOf(n: number) {
  const msgs: any[] = [];
  for (let i = 0; i < n; i++) {
    msgs.push({ role: "user", content: `turn ${i}` });
    msgs.push({ role: "assistant", content: [{ type: "toolCall", id: `tc${i}`, name: "Read", arguments: { path: `/f${i}` } }] });
    msgs.push({ role: "toolResult", toolCallId: `tc${i}`, toolName: "Read", content: [{ type: "text", text: `body ${i} `.repeat(80) }] });
  }
  return msgs.map((m, i) => ({ type: "message", id: `e${i}`, message: m, timestamp: Date.now() - 3600_000 + i }));
}

const ctx = (branch: any[]) => ({
  sessionManager: { getBranch: () => branch, getEntries: () => branch, getSessionDir: () => join(tmpdir(), `acm-retry-${process.pid}`) },
  ui: { notify: vi.fn(), setStatus: vi.fn() },
  getContextUsage: () => ({ percent: 10 }),
});

describe("graph sync after a failed insert", () => {
  it("does not keep the id as synced", async () => {
    fail = true;
    const branch = branchOf(8);
    await tools["acm_slide"]("s1", { keepMessages: 2 }, { aborted: false }, vi.fn(), ctx(branch));
    await new Promise((r) => setTimeout(r, 10));
    expect(graphSyncedIds.size).toBe(0);
  });
});
