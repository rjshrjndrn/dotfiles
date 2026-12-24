// Pure: session branch -> handover prompt, reply -> { name, body }, path. No SDK imports.

import { conversationText } from "../task-log/prompt.ts";

type Entry = { id?: string; type: string; summary?: string; firstKeptEntryId?: string; message?: { role?: string; content?: unknown } };

/** Newest compaction summary (if any), then the messages it did not cover. */
export function handoverInput(branch: Entry[], maxChars: number): string {
  const c = branch.findLastIndex((e) => e.type === "compaction");
  if (c < 0) return conversationText(branch, maxChars);
  const kept = branch.findIndex((e) => e.id === branch[c].firstKeptEntryId);
  const head = `<compaction-summary>\n${branch[c].summary ?? ""}\n</compaction-summary>`;
  const tail = conversationText(branch.slice(kept >= 0 && kept < c ? kept : c + 1), maxChars - head.length);
  return tail ? `${head}\n\n${tail}` : head;
}

export function buildHandoverPrompt(o: { focus: string; conversation: string }): string {
  return [
    "Write a handover of <session>. A new agent session reads it as its only context.",
    o.focus ? `Main focus: ${o.focus}. Shape the whole handover around it; leave out what does not serve it.` : "",
    "",
    "Line 1: NAME: <3-6 word kebab-case name of the work>",
    "Then an empty line, then markdown with these sections, short bullets:",
    "- Goal: what the user wants.",
    "- Decisions: what was chosen and why.",
    "- Files and systems: paths, repos, services involved.",
    "- State: what is done and proven (commits, test results), what is not.",
    "- Open items and risks.",
    "- Next step.",
    "",
    "Rules: facts from the session only, no plans as facts. Plain short words. No preamble, no fence.",
    "NEVER write passwords, keys, tokens or secret values.",
    "",
    "<session>",
    o.conversation,
    "</session>",
  ]
    .filter((l, i, a) => l !== "" || a[i - 1] !== "")
    .join("\n");
}

const slug = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 60).replace(/-+$/, "");

/** Line 1 "NAME: x" -> safe slug; the rest is the body. */
export function parseHandover(reply: string): { name: string; body: string } {
  const m = reply.match(/^\s*NAME:(.*)\n?/);
  if (!m) return { name: "session", body: reply.trim() };
  return { name: slug(m[1]) || "session", body: reply.slice(m[0].length).trim() };
}

export const handoverPath = (name: string, suffix: string) => `/tmp/pi-handover-${name}-${suffix}.md`;
