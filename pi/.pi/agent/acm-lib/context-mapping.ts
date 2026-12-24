/**
 * Map each LLM-visible message to its JSONL entry id, and find where a
 * slide cuts.
 *
 * The ids come from pi's own projection (sessionManager
 * .buildSessionProjection()), which lists each context entry with the
 * messages pi makes from it. Do not copy pi's rules here: a hand-made
 * copy was wrong twice (custom messages, then failed replies that pi
 * hides with a context_edit on retry).
 *
 * The hook gets copies of projection.messages, in the same order, without
 * the system messages. That makes position a valid key. If another
 * handler added or removed messages first, the counts differ and
 * positions are unknown: tool results then keep their id through
 * toolCallId, and other messages get null.
 *
 * Must run AFTER the slide cut and in-place changes (clear, compact,
 * inject keep positions), but BEFORE pinned prepend (prependPinned
 * returns the ids it adds).
 */

export interface ActiveSlide {
  cutoffEntryId: string;
  summary: string;
}

/** The part of pi's SessionProjection that ACM reads. */
export interface Projection {
  entries: { sourceEntry: { id: string }; messages: any[] }[];
}

const isSystem = (m: any) => m?.role === "system";

/** Entry id for each non-system projected message, in order. */
export function projectedIds(projection: Projection): string[] {
  const ids: string[] = [];
  for (const e of projection.entries) {
    for (const m of e.messages) if (!isSystem(m)) ids.push(e.sourceEntry.id);
  }
  return ids;
}

/**
 * Index in the hook messages where the cutoff entry starts, or null if
 * the cutoff is not in the context. A cutoff entry that pi hid cuts at
 * the next message.
 */
export function slideStart(projection: Projection, cutoffEntryId: string, hook: any[]): number | null {
  let pos = 0;
  let target: any = undefined;
  let found = false;
  for (const e of projection.entries) {
    const visible = e.messages.filter((m) => !isSystem(m));
    if (e.sourceEntry.id === cutoffEntryId) {
      found = true;
      target = visible[0];
      break;
    }
    pos += visible.length;
  }
  if (!found) return null;
  if (projectedIds(projection).length === hook.length) return pos;
  // Counts differ: find the cutoff message itself.
  if (!target) return null;
  const i = hook.findIndex((m) => m?.role === target.role && m?.timestamp === target.timestamp);
  return i >= 0 ? i : null;
}

/**
 * Entry id for each message to send. `hookLength` is the number of hook
 * messages before the cut. `cut` is the slideStart() result that was
 * applied: when it is above 0, messages[0] is the slide summary (null).
 * `tcEntryId` maps toolCallId to entry id for the fallback.
 */
export function alignEntryIds(
  projection: Projection,
  hookLength: number,
  messages: any[],
  cut: number | null,
  tcEntryId: Map<string, string>,
): (string | null)[] {
  const posIds = projectedIds(projection);
  const matched = posIds.length === hookLength;
  const sliced = cut !== null && cut > 0;
  return messages.map((m, i) => {
    if (sliced && i === 0) return null;
    if (matched) return posIds[sliced ? cut! + i - 1 : i] ?? null;
    return m?.role === "toolResult" && m.toolCallId ? tcEntryId.get(m.toolCallId) ?? null : null;
  });
}

/**
 * Move a slide cut past tool results whose toolCall is before the cut. The
 * API rejects a tool_result without its tool_use. A slide keeps a suffix
 * and results come after their call, so orphans are only at the head.
 * Moving the cut (not filtering) keeps alignEntryIds right. This repairs
 * cutoffs that the old cut rule persisted. Model: AcmSlide.tla "shift".
 */
export function skipOrphanResults(hook: any[], pos: number): number {
  while (pos < hook.length && hook[pos]?.role === "toolResult") pos++;
  return pos;
}
