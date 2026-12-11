/**
 * Within one turn every request must only append to the previous one.
 * The session is as pi 1.9.0 stores it: a system entry first, and the
 * hook gets a fresh clone of the messages each request. This covers the
 * whole prompt, not only the first user message.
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
import { _resetState } from "../acm-lib/state.ts";
import { hashMessages, firstChangedIndex } from "../acm-lib/prefix-diff.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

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

const msgs: any[] = [];
const branch: any[] = [];
function push(m: any) {
  msgs.push(m);
  branch.push({ type: "message", id: `e${branch.length}`, message: m });
}
const ctx = () => ({
  sessionManager: { getBranch: () => branch, getEntries: () => branch, getSessionDir: () => join(tmpdir(), `acm-turn-${process.pid}`) },
  ui: { notify: vi.fn(), setStatus: vi.fn() },
  getContextUsage: () => ({ percent: 10 }),
});
const request = () => handlers["context_with_system"]({ messages: structuredClone(msgs) }, ctx()).messages;

describe("one turn after old results were cleared", () => {
  it("only appends from request to request", async () => {
    msgs.length = 0; branch.length = 0;
    branch.push({ type: "message", id: "sys", message: { role: "system", content: "sys" } });
    let n = 0;
    const tool = (text: string) => {
      const id = `tc${n++}`;
      push({ role: "assistant", content: [{ type: "thinking", thinking: "t" }, { type: "toolCall", id, name: "bash", arguments: { command: "x" } }] });
      push({ role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text }] });
    };
    for (let u = 0; u < 6; u++) { push({ role: "user", content: `user ${u}` }); tool(`out ${u} `.repeat(100)); }

    const sent: string[][] = [hashMessages(request())];
    for (let step = 0; step < 3; step++) {
      tool(`more ${step} `.repeat(100));
      if (step === 1) await tools["acm_status"]("s", {}, { aborted: false }, vi.fn(), ctx());
      sent.push(hashMessages(request()));
    }
    for (let i = 1; i < sent.length; i++) expect(firstChangedIndex(sent[i - 1], sent[i])).toBe(-1);
  });
});
