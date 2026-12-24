import { describe, it, expect } from "vitest";
import { buildPrompt, conversationText, entriesSince } from "../adhoc-commands-lib/task-log/prompt.ts";

/**
 * conversationText: user and assistant text only (no thinking, tool calls or
 * tool results), the newest maxChars only.
 *
 * buildPrompt: the diary is the current state. The model returns only the
 * blocks to add or update, or NONE. With an id, only that task.
 */

const msg = (role: string, content: unknown) => ({ type: "message", message: { role, content } });

const branch = [
  msg("user", "add the check"),
  msg("assistant", [
    { type: "thinking", thinking: "secret plan" },
    { type: "text", text: "**EFF** OR-1 done" },
    { type: "toolCall", name: "bash", arguments: { command: "ls" } },
  ]),
  msg("toolResult", [{ type: "text", text: "big output" }]),
  { type: "custom", customType: "x", data: {} },
  msg("user", [{ type: "text", text: "thanks" }]),
];

describe("conversationText", () => {
  it("keeps user and assistant text only", () => {
    expect(conversationText(branch, 10_000)).toBe("User: add the check\n\nAssistant: **EFF** OR-1 done\n\nUser: thanks");
  });

  it("keeps only the newest maxChars", () => {
    expect(conversationText(branch, 12)).toBe("User: thanks");
  });
});

/**
 * entriesSince: keep only entries at or after startMs (local midnight), so
 * yesterday's work does not go into today's diary. An entry without a
 * timestamp is dropped.
 */
describe("entriesSince", () => {
  const at = (ts: string | undefined, text: string) => ({ ...msg("user", text), timestamp: ts });
  const start = Date.parse("2026-12-23T00:00:00+01:00");

  it("keeps entries from the start on", () => {
    const b = [
      at("2026-12-22T22:59:59.999Z", "yesterday"),
      at("2026-12-22T23:00:00.000Z", "midnight"),
      at("2026-12-23T10:00:00.000Z", "today"),
      at(undefined, "no time"),
    ];
    expect(conversationText(entriesSince(b, start), 10_000)).toBe("User: midnight\n\nUser: today");
  });
});

describe("buildPrompt", () => {
  const base = { note: "", diary: "- [ ] old [OR-2](u)", conversation: "User: hi" };

  it("gives the diary as state and asks for changed blocks or NONE", () => {
    const p = buildPrompt(base);
    expect(p).toContain("<diary>\n- [ ] old [OR-2](u)\n</diary>");
    expect(p).toContain("<session>\nUser: hi\n</session>");
    expect(p).toContain("NONE");
    expect(p).toContain("every task");
  });

  it("limits the work to one task when an id is given", () => {
    const p = buildPrompt({ ...base, id: "OR-7", url: "https://linear.app/openreplay/issue/OR-7" });
    expect(p).toContain("only task OR-7");
    expect(p).toContain("[OR-7](https://linear.app/openreplay/issue/OR-7)");
  });

  it("adds the note", () => {
    expect(buildPrompt({ ...base, note: "tests pass" })).toContain("tests pass");
  });

  // The diary helps the user recall the day: why, not only what.
  it("asks for W: (why) first, then F: (found) and D: (decided) with a reason", () => {
    const p = buildPrompt(base);
    expect(p).toContain('"    - W: ');
    expect(p).toContain('"    - F: ');
    expect(p).toContain('"    - D: ');
    expect(p).toMatch(/W: .*first sub-line/);
    expect(p).toMatch(/because/);
  });

  it("adds a W: line when it updates an old block", () => {
    expect(buildPrompt(base)).toMatch(/no W: line.*add one/);
  });

  // A block is a high-level view of the task, not a list of steps.
  it("asks for a high-level view without steps, commits, tests, files or functions", () => {
    const p = buildPrompt(base);
    expect(p).toContain("High level: the task, its reason and its result.");
    expect(p).toContain("No steps, commits, tests, file names or function names.");
  });

  it("limits a block to 3 sub-lines of max 15 words, also on update", () => {
    const p = buildPrompt(base);
    expect(p).toContain("max 3 in all");
    expect(p).toContain("max 15 words");
    expect(p).not.toContain("max 5 in all");
    expect(p).toMatch(/merge the old and new lines.*max 3/);
  });

  it("drops the facts-only rules and keeps the secret rule", () => {
    const p = buildPrompt(base);
    expect(p).not.toContain("results only");
    expect(p).not.toContain("max 8 sub-bullets");
    expect(p).toContain("NEVER write passwords");
  });
});
