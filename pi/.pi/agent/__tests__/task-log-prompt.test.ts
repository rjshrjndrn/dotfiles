import { describe, it, expect } from "vitest";
import { conversationText, assistantTexts } from "../adhoc-commands-lib/task-log/prompt.ts";

/**
 * The summary call gets the session as plain text:
 * - user and assistant text only; no thinking, no tool calls, no tool results
 *   (they are large and the summary needs results stated in the replies)
 * - only the newest maxChars, so a long session has a cost limit
 * assistantTexts gives the assistant texts, oldest first, for the EFF lookup.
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
    const t = conversationText(branch, 10_000);
    expect(t).toBe("User: add the check\n\nAssistant: **EFF** OR-1 done\n\nUser: thanks");
  });

  it("keeps only the newest maxChars", () => {
    const t = conversationText(branch, 12);
    expect(t).toBe("User: thanks");
  });
});

describe("assistantTexts", () => {
  it("lists assistant texts oldest first", () => {
    expect(assistantTexts(branch)).toEqual(["**EFF** OR-1 done"]);
  });
});
