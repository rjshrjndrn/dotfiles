/**
 * Each slide must index only results that were never sent to the graph.
 * The slide GC drops slid-away ids from recallIndex, and the branch still
 * holds those entries, so every later slide inserted them all again.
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

const inserted: string[] = [];
vi.mock("../acm-lib/graph.ts", async (orig) => ({
  ...(await orig<any>()),
  isGraphReady: () => true,
  insertToolResult: vi.fn(async (e: any) => { inserted.push(e.id); }),
  getGraphStats: vi.fn(async () => ({ toolResults: 0, filePaths: 0 })),
  getGraphSummary: vi.fn(async () => ({ toolResults: 0, filePaths: [] })),
}));

import registerExtension, { discoverLocalTools } from "../extensions/acm.ts";
import { _resetState } from "../acm-lib/state.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tools: Record<string, Function> = {};
let branch: any[] = [];

beforeAll(() => {
  registerExtension({
    on: vi.fn(),
    appendEntry: vi.fn(),
    registerTool: vi.fn((t: any) => { tools[t.name] = t.execute; }),
    registerCommand: vi.fn(),
  });
});

beforeEach(() => {
  _resetState();
  discoverLocalTools([{ name: "Read" }], {});
  inserted.length = 0;
});

const ctx = () => ({
  sessionManager: {
    getBranch: () => branch, getEntries: () => branch,
    getSessionDir: () => join(tmpdir(), `acm-resync-${process.pid}`),
  },
  ui: { notify: vi.fn(), setStatus: vi.fn() },
  getContextUsage: () => ({ percent: 10 }),
});

function turns(from: number, n: number): any[] {
  const out: any[] = [];
  for (let i = from; i < from + n; i++) {
    out.push({ role: "user", content: `turn ${i}` });
    out.push({ role: "assistant", content: [{ type: "toolCall", id: `tc${i}`, name: "Read", arguments: { path: `/f${i}` } }] });
    out.push({ role: "toolResult", toolCallId: `tc${i}`, toolName: "Read", content: [{ type: "text", text: `body ${i}` }] });
  }
  return out;
}

const toBranch = (msgs: any[]) =>
  msgs.map((m, i) => ({ type: "message", id: `e${i}`, message: m, timestamp: Date.now() - 3600_000 + i }));

describe("slide graph sync", () => {
  it("does not insert the same tool result again on a second slide", async () => {
    const first = turns(0, 6);
    branch = toBranch(first);
    await tools["acm_slide"]("s1", { keepMessages: 2 }, { aborted: false }, vi.fn(), ctx());
    const afterFirst = [...inserted];
    expect(afterFirst.length).toBeGreaterThan(0);

    branch = toBranch([...first, ...turns(6, 4)]);
    inserted.length = 0;
    await tools["acm_slide"]("s2", { keepMessages: 2 }, { aborted: false }, vi.fn(), ctx());
    expect(inserted.filter((id) => afterFirst.includes(id))).toEqual([]);
    expect(inserted.length).toBeGreaterThan(0);
  });
});
