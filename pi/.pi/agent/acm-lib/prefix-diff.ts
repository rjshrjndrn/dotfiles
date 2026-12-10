/**
 * Prefix diff: find where an outgoing request first differs from the
 * previous one. Anthropic's prompt cache matches a byte prefix, so any
 * change at index i re-writes the cache from message i onward.
 */

import { createHash } from "node:crypto";

/** One short hash per message, over its role and content. */
export function hashMessages(messages: any[]): string[] {
  return messages.map((m) =>
    createHash("sha1")
      .update(JSON.stringify([m?.role, m?.content]))
      .digest("hex")
      .slice(0, 12),
  );
}

/**
 * Index of the first message in `next` that differs from `prev`.
 * -1 when `next` only appends to `prev` (cache-safe) or `prev` is empty.
 */
export function firstChangedIndex(prev: string[], next: string[]): number {
  if (prev.length === 0) return -1;
  const n = Math.min(prev.length, next.length);
  for (let i = 0; i < n; i++) {
    if (prev[i] !== next[i]) return i;
  }
  return next.length < prev.length ? next.length : -1;
}
