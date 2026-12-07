/**
 * Pure helpers for the session-switch extension. No SDK imports, so they
 * stay unit-testable. Matching mirrors `pi --session <id>`: exact id first,
 * then prefix. Unlike the CLI we refuse ambiguous prefixes instead of
 * taking the first hit.
 */

export interface SessionRef {
  id: string;
  path: string;
  cwd: string;
  name?: string;
  modified: Date;
}

export type ResolveResult = { ok: true; session: SessionRef } | { ok: false; error: string };

const MIN_PREFIX = 4;

export function describeSession(s: SessionRef): string {
  const label = s.name?.trim() || s.id.slice(0, 8);
  return `${label} (${s.id.slice(0, 8)}) in ${s.cwd}, last active ${s.modified.toISOString().slice(0, 16).replace("T", " ")}`;
}

export function resolveSession(sessions: SessionRef[], query: string, currentPath?: string): ResolveResult {
  const q = query.trim();
  if (q.length < MIN_PREFIX) {
    return { ok: false, error: `Session id must be at least ${MIN_PREFIX} characters.` };
  }

  let match = sessions.find((s) => s.id === q);
  if (!match) {
    const hits = sessions.filter((s) => s.id.startsWith(q));
    if (hits.length === 0) return { ok: false, error: `No session matches "${q}".` };
    if (hits.length > 1) {
      const list = hits.map((s) => `- ${s.id}: ${describeSession(s)}`).join("\n");
      return { ok: false, error: `Ambiguous id "${q}", ${hits.length} sessions match:\n${list}` };
    }
    match = hits[0];
  }

  if (currentPath && match.path === currentPath) {
    return { ok: false, error: "Already in that session." };
  }
  return { ok: true, session: match };
}
