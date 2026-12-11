import { describe, it, expect } from "vitest";
import { alignEntryIds } from "../acm-lib/context-mapping.ts";

// Branch entries: full history. Non-message entries interleaved.
function entry(id: string, role: string, content: any = "x") {
  return { id, type: "message", message: { role, content } };
}
const custom = (id: string) => ({ id, type: "custom", message: null });

describe("alignEntryIds — no slide", () => {
  it("aligns messages to branch message-entries by position", () => {
    const branch = [
      entry("e1", "user"),
      entry("e2", "assistant"),
      entry("e3", "toolResult"),
    ];
    // event.messages: SDK refs (different objects), same order/count
    const messages = [
      { role: "user", content: "x" },
      { role: "assistant", content: "y" },
      { role: "toolResult", content: "z" },
    ];
    expect(alignEntryIds(branch, messages, null)).toEqual(["e1", "e2", "e3"]);
  });

  it("skips non-message branch entries when aligning", () => {
    const branch = [
      custom("c0"),
      entry("e1", "user"),
      custom("c1"),
      entry("e2", "assistant"),
    ];
    const messages = [
      { role: "user", content: "x" },
      { role: "assistant", content: "y" },
    ];
    expect(alignEntryIds(branch, messages, null)).toEqual(["e1", "e2"]);
  });

  it("pushes null when messages exceed branch message-entries (guard)", () => {
    const branch = [entry("e1", "user")];
    const messages = [
      { role: "user", content: "x" },
      { role: "assistant", content: "unexpected" },
    ];
    expect(alignEntryIds(branch, messages, null)).toEqual(["e1", null]);
  });
});

describe("alignEntryIds — slide active", () => {
  it("maps messages[0] summary to null, rest to branch from cutoff", () => {
    const branch = [
      entry("e1", "user"),      // before cutoff (slid away)
      entry("e2", "assistant"), // before cutoff
      entry("e3", "user"),      // cutoff
      entry("e4", "assistant"),
      entry("e5", "toolResult"),
    ];
    // After slide: [summary, e3.msg, e4.msg, e5.msg]
    const messages = [
      { role: "user", content: [{ type: "text", text: "<summary>\n...\n</summary>" }] },
      { role: "user", content: "x" },
      { role: "assistant", content: "y" },
      { role: "toolResult", content: "z" },
    ];
    const slide = { cutoffEntryId: "e3", summary: "..." };
    expect(alignEntryIds(branch, messages, slide)).toEqual([null, "e3", "e4", "e5"]);
  });

  it("counts non-message entries before cutoff correctly", () => {
    const branch = [
      entry("e1", "user"),
      custom("c1"),            // non-message before cutoff
      entry("e2", "assistant"), // cutoff
      entry("e3", "toolResult"),
    ];
    const messages = [
      { role: "user", content: [{ type: "text", text: "<summary></summary>" }] },
      { role: "assistant", content: "y" },
      { role: "toolResult", content: "z" },
    ];
    const slide = { cutoffEntryId: "e2", summary: "s" };
    expect(alignEntryIds(branch, messages, slide)).toEqual([null, "e2", "e3"]);
  });

  it("falls back to no-slide alignment if cutoff not found in branch", () => {
    const branch = [entry("e1", "user"), entry("e2", "assistant")];
    const messages = [
      { role: "user", content: "x" },
      { role: "assistant", content: "y" },
    ];
    const slide = { cutoffEntryId: "GONE", summary: "s" };
    expect(alignEntryIds(branch, messages, slide)).toEqual(["e1", "e2"]);
  });
});

describe("alignEntryIds — system entries", () => {
  // pi stores system prompts as role:"system" message entries in the branch
  // but filters them out of event.messages, so they must not take a slot.
  const sys = (id: string) => ({ type: "message", id, message: { role: "system", content: "" } });
  const m = (id: string, role: string) => ({ type: "message", id, message: { role, content: id } });

  it("skips a system entry at the start", () => {
    const branch = [sys("s0"), m("e1", "user"), m("e2", "assistant")];
    const messages = [{ role: "user" }, { role: "assistant" }];
    expect(alignEntryIds(branch, messages, null)).toEqual(["e1", "e2"]);
  });

  it("skips system entries before and after a slide cutoff", () => {
    const branch = [sys("s0"), m("e1", "user"), m("e2", "assistant"), m("e3", "user"), sys("s1"), m("e4", "assistant")];
    const messages = [{ role: "user" }, { role: "user" }, { role: "assistant" }];
    expect(alignEntryIds(branch, messages, { cutoffEntryId: "e3", summary: "" })).toEqual([null, "e3", "e4"]);
  });
});

describe("alignEntryIds — entries that are not plain messages", () => {
  // pi turns custom_message and branch_summary entries into one message
  // each (role "custom" and "branchSummary"). The name_session nudge is a
  // custom_message, so without a slot every later id was off by one.
  const m = (id: string, role: string) => ({ type: "message", id, message: { role, content: id } });
  const cm = (id: string) => ({ type: "custom_message", id, customType: "nudge", content: "c", display: false });
  const bs = (id: string) => ({ type: "branch_summary", id, summary: "s", fromId: "x" });

  it("gives a custom_message its own slot", () => {
    const branch = [m("e1", "user"), cm("c1"), m("e2", "assistant"), m("e3", "toolResult")];
    const messages = [{ role: "user" }, { role: "custom" }, { role: "assistant" }, { role: "toolResult" }];
    expect(alignEntryIds(branch, messages, null)).toEqual(["e1", "c1", "e2", "e3"]);
  });

  it("gives a branch_summary its own slot", () => {
    const branch = [bs("b1"), m("e1", "user"), m("e2", "assistant")];
    const messages = [{ role: "branchSummary" }, { role: "user" }, { role: "assistant" }];
    expect(alignEntryIds(branch, messages, null)).toEqual(["b1", "e1", "e2"]);
  });

  it("counts a custom_message before a slide cutoff", () => {
    const branch = [m("e1", "user"), cm("c1"), m("e2", "assistant"), m("e3", "user"), m("e4", "assistant")];
    const messages = [{ role: "user" }, { role: "user" }, { role: "assistant" }];
    expect(alignEntryIds(branch, messages, { cutoffEntryId: "e3", summary: "" })).toEqual([null, "e3", "e4"]);
  });
});
