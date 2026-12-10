/**
 * _resetState must also clear the active slide, or tests in one file
 * depend on the order they run in.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({ estimateTokens: vi.fn(() => 0) }));
vi.mock("@earendil-works/pi-agent-core", () => ({}));
import { _resetState, setActiveSlide, getActiveSlide } from "../acm-lib/state.ts";

describe("_resetState", () => {
  it("clears the active slide", () => {
    setActiveSlide({ cutoffEntryId: "e1", summary: "s" });
    _resetState();
    expect(getActiveSlide()).toBeNull();
  });
});
