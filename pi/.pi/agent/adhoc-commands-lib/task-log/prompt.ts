// Pure: session branch -> summary prompt for /task-log. No SDK imports.

type Entry = { type: string; message?: { role?: string; content?: unknown } };

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n")
      : "";

const said = (branch: Entry[], role: string) =>
  branch.filter((e) => e.type === "message" && e.message?.role === role).map((e) => textOf(e.message!.content).trim());

/** Assistant texts, oldest first. */
export const assistantTexts = (branch: Entry[]) => said(branch, "assistant").filter(Boolean);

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

export function buildPrompt(o: { id: string; url: string; note: string; diary: string; conversation: string }): string {
  return [
    `Write the vimwiki diary block for Linear task ${o.id}, from the session below.`,
    "Rules:",
    "- Reply with the block only. No fence, no other text.",
    `- First line: "- [ ] <short summary> [${o.id}](${o.url})". Use "[x]" only when the task is done.`,
    "- Then max 8 sub-bullets, indented 4 spaces: proven results (commits, tests, deploys) and state.",
    '- Open items as "    - [ ] <item>". Sub-issues get their own line with their own link.',
    "- Plain short words. Names, issue ids, hosts, paths and results only.",
    "- NEVER write passwords, keys, tokens or secret values.",
    `- If today's diary already has a block for ${o.id}, update it: keep its facts, add the new ones.`,
    o.note ? `- User note to include: ${o.note}` : "",
    "",
    "<diary>",
    o.diary,
    "</diary>",
    "",
    "<session>",
    o.conversation,
    "</session>",
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
}
