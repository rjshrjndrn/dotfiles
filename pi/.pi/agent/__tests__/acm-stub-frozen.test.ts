/**
 * Stubs are written into the message in place, so a later request sees the
 * stub as content. buildStub must return it as it is. Rebuilding it changed
 * the id (? -> e9) and keywords and broke the prompt cache.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn(() => 0) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));

import { buildStub, clearSet, toolCallIdToEntryId, _resetState } from "../acm-lib/state.ts";

describe("cleared stub", () => {
  it("is the same when built again from its own output", () => {
    _resetState();
    clearSet.add("tc1");
    const msg: any = { role: "toolResult", toolCallId: "tc1", toolName: "Read",
      content: [{ type: "text", text: "export function login() { return token; }" }] };
    const first = buildStub(msg);
    msg.content = [{ type: "text", text: first }];
    toolCallIdToEntryId.set("tc1", "e9");
    expect(buildStub(msg)).toBe(first);
  });
});
