/**
 * The prune prompt tells the model to call acm_map, acm_pin and acm_slide.
 * They are deferred, so startPrune declares them first. Spec: LeanStart.tla.
 *  - only missing tools are added (no needless tool delta)
 *  - the other active tools stay, in order (no removal)
 *  - nothing to add gives null, so the caller skips setActiveTools
 */
import { describe, it, expect } from "vitest";
import { PRUNE_TOOLS, withPruneTools } from "../acm-lib/prune-tools.ts";

describe("withPruneTools", () => {
  it("names the tools that the prune prompt uses", () => {
    expect(PRUNE_TOOLS).toEqual(["acm_map", "acm_pin", "acm_slide"]);
  });

  it("adds all 3 to a lean set and keeps the order", () => {
    expect(withPruneTools(["read", "acm_recall", "tool_search"])).toEqual([
      "read", "acm_recall", "tool_search", "acm_map", "acm_pin", "acm_slide",
    ]);
  });

  it("adds only the missing ones", () => {
    expect(withPruneTools(["read", "acm_pin"])).toEqual(["read", "acm_pin", "acm_map", "acm_slide"]);
  });

  it("gives null when all 3 are active", () => {
    expect(withPruneTools(["acm_slide", "read", "acm_map", "acm_pin"])).toBeNull();
  });
});
