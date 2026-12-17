// Tools that the ACM prune prompt tells the model to call. They are deferred
// for a lean start, so startPrune declares them before it sends the prompt.
// Spec: acm-lib/model/LeanStart.tla (add only missing tools, never remove).

export const PRUNE_TOOLS = ["acm_map", "acm_pin", "acm_slide"];

/** The active list with the missing prune tools added, or null when none is missing. */
export function withPruneTools(active: string[]): string[] | null {
  const missing = PRUNE_TOOLS.filter((t) => !active.includes(t));
  return missing.length === 0 ? null : [...active, ...missing];
}
