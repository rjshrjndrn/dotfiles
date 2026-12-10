/**
 * A cleared stub must not depend on recallIndex. acm_forget and acm_pin
 * delete recall entries, and the stub text then changed mid-session.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn(() => 0) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
import { buildStub, clearSet, recallIndex, _resetState } from "../acm-lib/state.ts";

describe("cleared stub and recallIndex", () => {
  it("is the same with and without a recall entry", () => {
    _resetState();
    clearSet.add("tc1");
    const msg: any = { role: "toolResult", toolCallId: "tc1", toolName: "Read",
      content: [{ type: "text", text: "export function login() { return token; } ".repeat(20) }] };
    recallIndex.set("tc1", { toolCallId: "tc1", toolName: "Read", keyTerms: "other words entirely", filePaths: [], charCount: 1, timestamp: 1 } as any);
    const withRecall = buildStub(msg, "e1");
    recallIndex.delete("tc1");
    expect(buildStub(msg, "e1")).toBe(withRecall);
  });
});
