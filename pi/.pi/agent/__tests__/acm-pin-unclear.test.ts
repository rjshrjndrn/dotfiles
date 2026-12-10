/**
 * Pinning a cleared tool result must bring its content back. The pin
 * tool looked the result up in toolCallIdToEntryId, which auto-clear
 * does not fill, so an auto-cleared result stayed a stub.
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

import registerExtension, { discoverLocalTools } from "../extensions/acm.ts";
import { _resetState, clearSet, toolCallIdToEntryId } from "../acm-lib/state.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tools: Record<string, Function> = {};
beforeAll(() => {
  registerExtension({
    on: vi.fn(), appendEntry: vi.fn(), registerCommand: vi.fn(),
    registerTool: vi.fn((t: any) => { tools[t.name] = t.execute; }),
  });
});
beforeEach(() => { _resetState(); discoverLocalTools([{ name: "Read" }], {}); });

describe("acm_pin on a cleared result", () => {
  it("removes it from the clear set when the mapping is empty", async () => {
    const branch = [
      { type: "message", id: "u1", message: { role: "user", content: "read" } },
      { type: "message", id: "a1", message: { role: "assistant", content: [{ type: "toolCall", id: "tc1", name: "Read", arguments: {} }] } },
      { type: "message", id: "r1", message: { role: "toolResult", toolCallId: "tc1", toolName: "Read", content: [{ type: "text", text: "body" }] } },
    ];
    clearSet.add("tc1");
    expect(toolCallIdToEntryId.size).toBe(0);
    const ctx = {
      sessionManager: { getBranch: () => branch, getEntries: () => branch, getSessionDir: () => join(tmpdir(), "acm-pin-u") },
      ui: { notify: vi.fn(), setStatus: vi.fn() },
    };
    await tools["acm_pin"]("p1", { entryId: "r1", action: "pin" }, { aborted: false }, vi.fn(), ctx);
    expect(clearSet.has("tc1")).toBe(false);
  });
});
