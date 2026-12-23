// Pure: find the Linear id for /task-log. No SDK imports.

export type IdResult = { ok: true; id: string; note: string; url: string } | { ok: false; error: string };

const ID = /\bOR-\d+\b/gi;
const url = (id: string) => `https://linear.app/openreplay/issue/${id}`;

/** args first; else the last id on the newest "**EFF**" line of the assistant texts (oldest first). */
export function resolveTaskId(args: string, assistantTexts: string[]): IdResult {
  const text = args.trim();
  const [first, ...rest] = text.split(/\s+/);
  if (first && /^OR-\d+$/i.test(first)) {
    const id = first.toUpperCase();
    return { ok: true, id, note: rest.join(" "), url: url(id) };
  }
  for (let i = assistantTexts.length - 1; i >= 0; i--) {
    const eff = assistantTexts[i].split("\n").find((l) => l.includes("**EFF**"));
    if (!eff) continue;
    const ids = eff.match(ID);
    if (!ids) return { ok: false, error: "no OR id in current EFF, use /task-log OR-xxxx" };
    const id = ids[ids.length - 1].toUpperCase();
    return { ok: true, id, note: text, url: url(id) };
  }
  return { ok: false, error: "no EFF line, use /task-log OR-xxxx" };
}
