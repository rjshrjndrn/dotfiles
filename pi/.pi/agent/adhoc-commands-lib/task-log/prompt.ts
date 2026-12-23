// Pure: session branch -> summary prompt for /task-log. No SDK imports.

type Entry = { type: string; timestamp?: string; message?: { role?: string; content?: unknown } };

/** Entries at or after startMs; entries without a timestamp are dropped. */
export const entriesSince = <T extends Entry>(branch: T[], startMs: number): T[] =>
  branch.filter((e) => e.timestamp !== undefined && Date.parse(e.timestamp) >= startMs);

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n")
      : "";

/** User and assistant text; whole turns from the newest back, up to maxChars. */
export function conversationText(branch: Entry[], maxChars: number): string {
  const parts = branch
    .filter((e) => e.type === "message" && (e.message?.role === "user" || e.message?.role === "assistant"))
    .map((e) => [e.message!.role === "user" ? "User" : "Assistant", textOf(e.message!.content).trim()] as const)
    .filter(([, t]) => t)
    .map(([r, t]) => `${r}: ${t}`);
  const kept: string[] = [];
  let size = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    size += parts[i].length + (kept.length ? 2 : 0);
    if (size > maxChars) break;
    kept.unshift(parts[i]);
  }
  return kept.join("\n\n");
}

export function buildPrompt(o: { id?: string; url?: string; note: string; diary: string; conversation: string }): string {
  const scope = o.id
    ? `Log only task ${o.id}. Its first line must have the link [${o.id}](${o.url}).`
    : "Log every task of the session that is new or changed.";
  return [
    "<diary> is today's vimwiki diary: the current state. Other sessions also write it.",
    `${scope} Compare <session> with <diary>.`,
    "Reply with only the blocks to add or update, separated by one empty line. No fence, no other text.",
    "If nothing is new or changed, reply NONE.",
    "",
    "Block format:",
    '- First line: "- [ ] <short summary> [OR-n](https://linear.app/openreplay/issue/OR-n)". Leave out the link when the task has no Linear id.',
    '- "[x]" only when the task is done.',
    "- Then max 8 sub-bullets, indented 4 spaces: results and state. Open items as \"    - [ ] <item>\".",
    "- Sub-issues get their own sub-line with their own link.",
    "- To update a block from <diary>: copy its first line word for word (you may change the box), keep its facts, add the new ones.",
    "- Only facts that the session states as done or measured (commits, test results, deploys). No plans as facts.",
    "- Plain short words. Names, issue ids, hosts, paths and results only.",
    "- NEVER write passwords, keys, tokens or secret values.",
    o.note ? `- User note to include: ${o.note}` : "",
    "",
    "<diary>",
    o.diary,
    "</diary>",
    "",
    "<session>",
    o.conversation,
    "</session>",
  ]
    .filter((l, i, a) => l !== "" || a[i - 1] !== "")
    .join("\n");
}
