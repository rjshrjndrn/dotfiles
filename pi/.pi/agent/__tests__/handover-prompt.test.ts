import { describe, it, expect } from "vitest";
import { buildHandoverPrompt, handoverInput, handoverPath, parseHandover } from "../adhoc-commands-lib/handover/prompt.ts";

const msg = (id: string, role: string, text: string) => ({ id, type: "message", message: { role, content: text } });

/**
 * handoverInput: the session text for the summary. After a compaction, the
 * newest compaction summary comes first, then the kept and later messages.
 * Messages before firstKeptEntryId are already in the summary.
 */
describe("handoverInput", () => {
  it("without compaction: all user and assistant text", () => {
    expect(handoverInput([msg("1", "user", "hi"), msg("2", "assistant", "yo")], 10_000)).toBe("User: hi\n\nAssistant: yo");
  });

  it("with compaction: newest summary, then messages from firstKeptEntryId", () => {
    const branch = [
      msg("1", "user", "old"),
      { id: "c1", type: "compaction", summary: "first sum", firstKeptEntryId: "1" },
      msg("2", "user", "dropped"),
      msg("3", "assistant", "kept"),
      { id: "c2", type: "compaction", summary: "second sum", firstKeptEntryId: "3" },
      msg("4", "user", "new"),
    ];
    expect(handoverInput(branch, 10_000)).toBe("<compaction-summary>\nsecond sum\n</compaction-summary>\n\nAssistant: kept\n\nUser: new");
  });

  it("with compaction and unknown firstKeptEntryId: messages after the compaction only", () => {
    const branch = [msg("1", "user", "old"), { id: "c", type: "compaction", summary: "sum", firstKeptEntryId: "x" }, msg("2", "user", "new")];
    expect(handoverInput(branch, 10_000)).toBe("<compaction-summary>\nsum\n</compaction-summary>\n\nUser: new");
  });
});

/**
 * buildHandoverPrompt: asks for a NAME line and a handover body. A focus is
 * the main lens. No secrets, facts only, no preamble.
 */
describe("buildHandoverPrompt", () => {
  it("asks for the NAME line, the sections, no secrets, and holds the session", () => {
    const p = buildHandoverPrompt({ focus: "", conversation: "User: hi" });
    expect(p).toMatch(/NAME:/);
    expect(p).toMatch(/goal/i);
    expect(p).toMatch(/next step/i);
    expect(p).toMatch(/secret/i);
    expect(p).toContain("<session>\nUser: hi\n</session>");
    expect(p).not.toMatch(/focus/i);
  });

  it("puts the focus in as the main lens", () => {
    expect(buildHandoverPrompt({ focus: "arch overview", conversation: "" })).toMatch(/focus.*arch overview/i);
  });
});

/**
 * parseHandover: NAME on line 1 becomes a safe slug and leaves the body.
 * Missing or empty NAME gives "session" and the full reply as body.
 */
describe("parseHandover", () => {
  it("reads NAME and removes it from the body", () => {
    expect(parseHandover("NAME: arch-overview-acm\n\n# Goal\nx")).toEqual({ name: "arch-overview-acm", body: "# Goal\nx" });
  });

  it("makes a safe slug: lowercase, [a-z0-9-], max 60 chars, no path escape", () => {
    expect(parseHandover("NAME: ../../etc/Pass Wd!\nb").name).toBe("etc-pass-wd");
    expect(parseHandover(`NAME: ${"a".repeat(80)}\nb`).name).toHaveLength(60);
  });

  it("missing or empty NAME: name session, full reply as body", () => {
    expect(parseHandover("# Goal\nx")).toEqual({ name: "session", body: "# Goal\nx" });
    expect(parseHandover("NAME: !!!\nbody")).toEqual({ name: "session", body: "body" });
  });
});

/** handoverPath: /tmp file with name and a unique suffix, so runs do not collide. */
describe("handoverPath", () => {
  it("puts name and suffix in a /tmp path", () => {
    expect(handoverPath("arch", "ab12cd34")).toBe("/tmp/pi-handover-arch-ab12cd34.md");
    expect(handoverPath("arch", "1")).not.toBe(handoverPath("arch", "2"));
  });
});
