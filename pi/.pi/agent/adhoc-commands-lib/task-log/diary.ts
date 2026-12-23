// Pure: put a task block into a vimwiki diary file. No SDK imports.

const isTask = (line: string) => /^- \[[ xX]\] /.test(line);
const linksTo = (line: string, id: string) => line.includes(`[${id}](`);

/** Replace the top-level block for id, or append it. Other text stays the same. */
export function upsertBlock(file: string | null, id: string, block: string): string {
  if (file === null) return block + "\n";
  const lines = file.split("\n");
  const start = lines.findIndex((l) => isTask(l) && linksTo(l, id));
  if (start >= 0) {
    let end = start + 1;
    while (end < lines.length && /^[ \t]+\S/.test(lines[end])) end++;
    return [...lines.slice(0, start), ...block.split("\n"), ...lines.slice(end)].join("\n");
  }
  const sep = file.endsWith("\n\n") ? "" : file.endsWith("\n") ? "\n" : "\n\n";
  return file + sep + block + "\n";
}

export type BlockResult = { ok: true; block: string } | { ok: false; error: string };

/** Keep the block from the first task line; drop fences and other text. */
export function cleanBlock(reply: string, id: string): BlockResult {
  const lines = reply.split("\n");
  const start = lines.findIndex(isTask);
  if (start < 0) return { ok: false, error: "model reply has no task line" };
  if (!linksTo(lines[start], id)) return { ok: false, error: `task line has no [${id}] link` };
  let end = start + 1;
  while (end < lines.length && /^[ \t]+\S/.test(lines[end])) end++;
  return { ok: true, block: lines.slice(start, end).join("\n") };
}
