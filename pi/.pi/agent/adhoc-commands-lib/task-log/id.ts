// Pure: /task-log arguments. No SDK imports.

export type Args = { id?: string; url?: string; note: string };

/** "[OR-id] [note]": an id limits the log to that task; no id means all tasks. */
export function parseArgs(args: string): Args {
  const text = args.trim();
  const [first, ...rest] = text.split(/\s+/);
  if (first && /^OR-\d+$/i.test(first)) {
    const id = first.toUpperCase();
    return { id, url: `https://linear.app/openreplay/issue/${id}`, note: rest.join(" ") };
  }
  return { note: text };
}
