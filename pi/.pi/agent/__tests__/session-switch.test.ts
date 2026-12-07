import { describe, it, expect } from "vitest";
import {
  resolveSession,
  describeSession,
  type SessionRef,
} from "../session-switch-lib/resolve.ts";

/**
 * Session Switch Behavior
 *
 * The agent passes a session id (full or prefix). We resolve it against
 * every session on disk (all folders) before calling the native
 * ctx.switchSession, which is what /resume uses after you pick a session.
 *
 * Rules:
 * - exact id match wins, even if it is also a prefix of another id
 * - otherwise a unique prefix match
 * - prefix shorter than 4 chars is rejected (too easy to hit the wrong one)
 * - several prefix matches = error listing the candidates, never guess
 * - no match = error
 * - target equal to the current session = error
 */

const s = (id: string, cwd: string, name?: string, modified = "2026-12-01T00:00:00Z"): SessionRef => ({
  id,
  path: `/sessions/${id}.jsonl`,
  cwd,
  name,
  modified: new Date(modified),
});

const sessions: SessionRef[] = [
  s("01a23747-b45d-75e8-8802-de3267c3e108", "/home/u/openreplay", "clickhouse pw", "2026-12-03T12:03:00Z"),
  s("01a2501f-7cc1-7272-aced-da5b3a5c9e94", "/home/u/vimwiki", "aws audit"),
  s("01a2501c-4ce6-7341-84ab-34bbb16176cc", "/home/u/vimwiki"),
  s("01a2501c", "/home/u/other"),
];

describe("resolveSession", () => {
  it("resolves a full id", () => {
    const r = resolveSession(sessions, "01a23747-b45d-75e8-8802-de3267c3e108");
    expect(r).toEqual({ ok: true, session: sessions[0] });
  });

  it("resolves a unique prefix", () => {
    const r = resolveSession(sessions, "01a23747");
    expect(r.ok && r.session.id).toBe("01a23747-b45d-75e8-8802-de3267c3e108");
  });

  it("prefers an exact id over prefix matches", () => {
    const r = resolveSession(sessions, "01a2501c");
    expect(r.ok && r.session.cwd).toBe("/home/u/other");
  });

  it("trims whitespace around the query", () => {
    const r = resolveSession(sessions, "  01a23747 ");
    expect(r.ok).toBe(true);
  });

  it("rejects an ambiguous prefix and lists the candidates", () => {
    const r = resolveSession(sessions, "01a250");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/ambiguous/i);
    expect(r.error).toContain("01a2501f");
    expect(r.error).toContain("01a2501c-4ce6");
  });

  it("rejects a prefix shorter than 4 chars", () => {
    const r = resolveSession(sessions, "01a");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/at least 4/i);
  });

  it("rejects an unknown id", () => {
    const r = resolveSession(sessions, "ffffffff");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/no session/i);
  });

  it("rejects switching to the current session", () => {
    const r = resolveSession(sessions, "01a23747", "/sessions/01a23747-b45d-75e8-8802-de3267c3e108.jsonl");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/already/i);
  });
});

describe("describeSession", () => {
  it("shows name, folder and last-modified date", () => {
    const d = describeSession(sessions[0]);
    expect(d).toContain("clickhouse pw");
    expect(d).toContain("/home/u/openreplay");
    expect(d).toContain("2026-12-03");
  });

  it("falls back to the short id when there is no name", () => {
    const d = describeSession(sessions[2]);
    expect(d).toContain("01a2501c");
    expect(d).toContain("/home/u/vimwiki");
  });
});
