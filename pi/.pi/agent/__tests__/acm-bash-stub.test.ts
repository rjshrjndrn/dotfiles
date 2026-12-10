/**
 * A cleared bash result keeps the end of the output (where errors and
 * results usually are) plus line and char counts, so the model does not
 * re-run the command to see how it ended. Stubs, once built, never change.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn(() => 0) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
import { buildStub, clearSet, toolCallIdToEntryId, _resetState } from "../acm-lib/state.ts";

const bash = (text: string, id = "tc1") => ({
  role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text }],
});

beforeEach(() => { _resetState(); clearSet.add("tc1"); });

describe("bash cleared stub", () => {
  const out = Array.from({ length: 40 }, (_, i) => `line ${i} ${"y".repeat(40)}`).join("\n") + "\nTests  3 failed | 700 passed";

  it("adds line and char counts and the output tail", () => {
    const s = buildStub(bash(out));
    expect(s.startsWith("[cleared: bash | id: ")).toBe(true);
    expect(s).toContain(`41 lines, ${out.length} chars`);
    expect(s).toContain("Tests  3 failed | 700 passed");
    expect(s).toContain("line 39");
    expect(s).not.toContain("line 30 ");
  });

  it("caps the tail at 300 chars", () => {
    const long = "x".repeat(5000);
    const s = buildStub(bash(long));
    const tail = s.slice(s.indexOf("\n") + 1);
    expect(tail.length).toBeLessThanOrEqual(300 + 60);
  });

  it("keeps the plain one-line stub for other tools", () => {
    const s = buildStub({ ...bash(out), toolName: "Read" });
    expect(s.includes("\n")).toBe(false);
  });
});
