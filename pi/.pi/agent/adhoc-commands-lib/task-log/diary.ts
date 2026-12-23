// Pure: put task blocks into a vimwiki diary file. No SDK imports.

const isTask = (line: string) => /^- \[[ xX]\] /.test(line);
const isSub = (line: string) => /^[ \t]+\S/.test(line);

/** Index after the indented lines that follow lines[start]. */
const blockEnd = (lines: string[], start: number) => {
  let end = start + 1;
  while (end < lines.length && isSub(lines[end])) end++;
  return end;
};

/** The first OR link on the first line, else the first line without its box. */
export function blockKey(block: string): string {
  const first = block.split("\n")[0];
  return first.match(/\[(OR-\d+)\]\(/)?.[1] ?? first.replace(/^- \[[ xX]\] /, "").trim();
}

/** Task blocks from the model reply. NONE, fences and other text give nothing. */
export function parseBlocks(reply: string): string[] {
  const lines = reply.split("\n");
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isTask(lines[i])) continue;
    const end = blockEnd(lines, i);
    blocks.push(lines.slice(i, end).join("\n").trimEnd());
    i = end - 1;
  }
  return blocks;
}

export type Applied = { content: string; added: string[]; updated: string[] };

/** Replace each block with the same key in place, or append it. Other text stays the same. */
export function applyBlocks(file: string | null, blocks: string[]): Applied {
  let content = file;
  const added: string[] = [];
  const updated: string[] = [];
  for (const block of blocks) {
    const key = blockKey(block);
    if (content === null) {
      content = block + "\n";
      added.push(key);
      continue;
    }
    const lines = content.split("\n");
    const start = lines.findIndex((l) => isTask(l) && blockKey(l) === key);
    if (start < 0) {
      content += (content.endsWith("\n\n") ? "" : content.endsWith("\n") ? "\n" : "\n\n") + block + "\n";
      added.push(key);
      continue;
    }
    const end = blockEnd(lines, start);
    if (lines.slice(start, end).join("\n") === block) continue;
    content = [...lines.slice(0, start), ...block.split("\n"), ...lines.slice(end)].join("\n");
    updated.push(key);
  }
  return { content: content ?? "", added, updated };
}
