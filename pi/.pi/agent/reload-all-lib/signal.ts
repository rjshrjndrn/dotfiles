/**
 * Pure logic for /reload-all. One pi writes a signal; every other pi
 * calls decide() to choose what to do with it. See
 * __tests__/reload-all-signal.test.ts for the rules.
 */

export type Kind = "reload" | "restart";
/** from: the sender's session file, so its restarted copy can find its report. */
export type Signal = { pid: number; ts: number; kind: Kind; from?: string };
export type Self = { pid: number; lastSeenTs: number; mode: string; idle: boolean };
export type Decision = "ignore" | "reload-now" | "defer";

export function encodeSignal(s: Signal): string {
  return JSON.stringify({ pid: s.pid, ts: s.ts, kind: s.kind, from: s.from });
}

export function parseSignal(text: string): Signal | null {
  try {
    const v = JSON.parse(text);
    if (!v || typeof v.pid !== "number" || typeof v.ts !== "number") return null;
    const sig: Signal = { pid: v.pid, ts: v.ts, kind: v.kind === "restart" ? "restart" : "reload" };
    if (typeof v.from === "string") sig.from = v.from;
    return sig;
  } catch {}
  return null;
}

export function decide(sig: Signal | null, self: Self): Decision {
  if (!sig || sig.pid === self.pid || self.mode !== "tui" || sig.ts <= self.lastSeenTs) return "ignore";
  return self.idle ? "reload-now" : "defer";
}
