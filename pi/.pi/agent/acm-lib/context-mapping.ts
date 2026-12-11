/**
 * Map each LLM-visible message to its immutable JSONL entry ID.
 *
 * Object refs do NOT survive the SDK message rebuild, and timestamps collide
 * for parallel tool results. The reliable method is POSITION ALIGNMENT against
 * the branch, computed while entry IDs are known (verified live via cross-check
 * against tcEntryId — see acm.ts PROOF diagnostic).
 *
 * Must run AFTER slide (which rebuilds messages) and in-place mutations
 * (clear/compact/inject preserve positions), but BEFORE pinned prepend
 * (which shifts positions — handled separately by prependPinned's return).
 */

export interface ActiveSlide {
  cutoffEntryId: string;
  summary: string;
}

/**
 * Number of messages pi makes from one context entry, as in pi's
 * sessionEntryToContextMessages(). `index` is the entry's position in the
 * context entry list: only a compaction at index 0 adds its summary.
 * System messages count only when the hook sees them.
 */
export function contextSlots(entry: any, index: number, withSystem = false): number {
  switch (entry?.type) {
    case "message":
      return entry.message && (withSystem || entry.message.role !== "system") ? 1 : 0;
    case "custom_message":
      return 1;
    case "branch_summary":
      return entry.summary ? 1 : 0;
    case "compaction":
      return index === 0 ? 1 + (withSystem && entry.systemMessage ? 1 : 0) : 0;
    default:
      return 0;
  }
}

/** Position in the message list where the slide cutoff entry starts, or null. */
export function slideStart(entries: any[], cutoffEntryId: string, withSystem = false): number | null {
  let pos = 0;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].id === cutoffEntryId) return pos;
    pos += contextSlots(entries[i], i, withSystem);
  }
  return null;
}

export function alignEntryIds(
  entries: any[],
  messages: any[],
  slide: ActiveSlide | null,
  withSystem = false,
): (string | null)[] {
  // One id per message pi makes from each entry. Counting only plain
  // message entries put every id after a custom message off by one.
  const slots: string[] = [];
  entries.forEach((e, i) => {
    for (let n = contextSlots(e, i, withSystem); n > 0; n--) slots.push(e.id);
  });

  let ptr = 0;
  let start = 0;
  const ids: (string | null)[] = [];

  if (slide) {
    const pos = slideStart(entries, slide.cutoffEntryId, withSystem);
    if (pos !== null && pos > 0) {
      // messages[0] is the slide summary (synthetic, no single entry ID)
      ids.push(null);
      start = 1;
      ptr = pos;
    }
    // cutoff not found or first: fall through to plain position alignment
  }

  for (let i = start; i < messages.length; i++) {
    ids.push(slots[ptr++] ?? null);
  }

  return ids;
}
