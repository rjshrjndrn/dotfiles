/**
 * pi's real session projection, for tests. Hand-made projections copy
 * pi's rules, and a wrong copy is what broke entry ids twice (custom
 * messages, then hidden failed replies). PI_ROOT overrides the path.
 */
import { homedir } from "node:os";
import { join } from "node:path";

const PI_ROOT = process.env.PI_ROOT
  ?? join(homedir(), ".local/share/mise/installs/npm-earendil-works-pi-coding-agent/latest/node_modules/@earendil-works/pi-coding-agent");

const pi: any = await import(join(PI_ROOT, "dist/index.js"));

/** Link entries into one branch (parentId chain) and project it as pi does. */
export function project(entries: any[]): any {
  let parent: string | null = null;
  let t = Date.parse("2026-01-01T00:00:00Z");
  const linked = entries.map((e) => {
    const out = { timestamp: new Date(t++).toISOString(), ...e, parentId: parent };
    parent = e.id;
    return out;
  });
  return pi.buildSessionProjection(linked, parent);
}

/** The non-system messages the context hook gets, as copies. */
export function hookMessages(projection: any): any[] {
  return structuredClone(projection.messages.filter((m: any) => m.role !== "system"));
}
