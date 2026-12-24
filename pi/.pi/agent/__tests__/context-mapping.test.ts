/**
 * Entry id for each message ACM sends, and where a slide cuts.
 *
 * Ids come from pi's own projection (buildSessionProjection), so they
 * follow every pi rule: custom messages, branch summaries, compaction,
 * and context_edit entries that hide or replace a message. pi hides a
 * failed reply (and its tool results) with a context_edit on retry.
 */
import { describe, it, expect, vi } from "vitest";
import { alignEntryIds, skipOrphanResults, slideStart } from "../acm-lib/context-mapping.ts";
import { project, hookMessages } from "./helpers/pi-projection.ts";

let n = 0;
const ts = () => Date.parse("2026-01-01T00:00:00Z") + 1000 * n++;
const sys = (id: string) => ({ type: "message", id, message: { role: "system", content: "", sections: { p: "P" }, timestamp: ts() } });
const user = (id: string) => ({ type: "message", id, message: { role: "user", content: id, timestamp: ts() } });
const asst = (id: string, ...calls: string[]) => ({
  type: "message", id,
  message: {
    role: "assistant", timestamp: ts(), stopReason: calls.length ? "toolUse" : "stop",
    content: [{ type: "text", text: id }, ...calls.map((c) => ({ type: "toolCall", id: c, name: "bash", arguments: {} }))],
  },
});
const failed = (id: string) => ({ type: "message", id, message: { role: "assistant", timestamp: ts(), stopReason: "error", errorMessage: "ECONNRESET", content: [] } });
const result = (id: string, call: string) => ({ type: "message", id, message: { role: "toolResult", toolCallId: call, toolName: "bash", content: [{ type: "text", text: id }], isError: false, timestamp: ts() } });
const hide = (id: string, target: string) => ({ type: "context_edit", id, targetId: target, replacement: null });
const replace = (id: string, target: string, text: string) => ({ type: "context_edit", id, targetId: target, replacement: { content: text } });
const nudge = (id: string) => ({ type: "custom_message", id, customType: "nudge", content: "c", display: false });
const marker = (id: string) => ({ type: "custom", id, customType: "acm-pin", data: {} });
const branchSummary = (id: string) => ({ type: "branch_summary", id, summary: "s", fromId: "x" });

const summaryMsg = { role: "user", content: [{ type: "text", text: "<summary>\nS\n</summary>" }] };

/** Run the mapping the way acm.ts does: cut, skip orphan results, then align. */
function map(entries: any[], cutoff?: string, tc = new Map<string, string>(), conv?: any[]) {
  const p = project(entries);
  const hook = conv ?? hookMessages(p);
  const start = cutoff ? slideStart(p, cutoff, hook) : null;
  const cut = start !== null && start > 0 ? skipOrphanResults(hook, start) : start;
  const messages = cut !== null && cut > 0 ? [summaryMsg, ...hook.slice(cut)] : hook;
  return { cut, messages, ids: alignEntryIds(p, hook.length, messages, cut, tc) };
}

describe("ids without a slide", () => {
  it("maps each message to its entry, skipping system and marker entries", () => {
    const { ids } = map([sys("s0"), user("u1"), marker("k1"), asst("a1", "t1"), result("r1", "t1"), sys("s1"), user("u2")]);
    expect(ids).toEqual(["u1", "a1", "r1", "u2"]);
  });

  it("gives custom messages and branch summaries their own id", () => {
    const { ids } = map([sys("s0"), branchSummary("b1"), user("u1"), nudge("c1"), asst("a1")]);
    expect(ids).toEqual(["b1", "u1", "c1", "a1"]);
  });

  it("T1: skips a failed reply that pi hid with a context_edit", () => {
    const { ids, messages } = map([sys("s0"), user("u1"), failed("f1"), hide("x1", "f1"), asst("a2", "t1"), result("r1", "t1")]);
    expect(messages.map((m: any) => m.role)).toEqual(["user", "assistant", "toolResult"]);
    expect(ids).toEqual(["u1", "a2", "r1"]);
  });

  it("T2: skips a hidden reply together with its hidden tool results", () => {
    const { ids } = map([
      sys("s0"), user("u1"), asst("f1", "t1", "t2"), result("fr1", "t1"), result("fr2", "t2"),
      hide("x1", "f1"), hide("x2", "fr1"), hide("x3", "fr2"), asst("a2", "t3"), result("r3", "t3"),
    ]);
    expect(ids).toEqual(["u1", "a2", "r3"]);
  });

  it("T5: keeps the id of a message whose content a context_edit replaced", () => {
    const { ids, messages } = map([sys("s0"), user("u1"), asst("a1", "t1"), result("r1", "t1"), replace("x1", "r1", "short"), user("u2")]);
    expect(ids).toEqual(["u1", "a1", "r1", "u2"]);
    expect(JSON.stringify(messages[2].content)).toContain("short");
  });
});

describe("slide cut", () => {
  it("cuts at the cutoff entry and maps the summary to null", () => {
    const { ids, messages } = map([sys("s0"), user("u1"), asst("a1"), user("u2"), asst("a2")], "u2");
    expect(messages[1].content).toBe("u2");
    expect(ids).toEqual([null, "u2", "a2"]);
  });

  it("T3: cuts at the right message when hidden entries come before the cutoff", () => {
    const { ids, messages } = map([
      sys("s0"), user("u1"), asst("f1", "t1", "t2"), result("fr1", "t1"), result("fr2", "t2"),
      hide("x1", "f1"), hide("x2", "fr1"), hide("x3", "fr2"), asst("a2"), user("u2"), asst("a3", "t3"), result("r3", "t3"),
    ], "u2");
    expect(messages[1].content).toBe("u2");
    expect(messages.map((m: any) => m.role)).toEqual(["user", "user", "assistant", "toolResult"]);
    expect(ids).toEqual([null, "u2", "a3", "r3"]);
  });

  it("T4: a hidden entry after the cutoff does not move the cut", () => {
    const { ids, messages } = map([
      sys("s0"), user("u1"), asst("a1"), user("u2"), failed("f1"), hide("x1", "f1"), asst("a2", "t1"), result("r1", "t1"),
    ], "u2");
    expect(messages[1].content).toBe("u2");
    expect(ids).toEqual([null, "u2", "a2", "r1"]);
  });

  // Session 01a2a7e7: the old cut rule persisted a custom entry between a
  // toolCall and its results. Each request then got a 400 (tool_result
  // without tool_use). Model: AcmSlide.tla, Filter "shift".
  it("skips results whose toolCall is before a stale cutoff, and keeps ids aligned", () => {
    const { ids, messages } = map([
      sys("s0"), user("u1"), asst("a1", "t1", "t2"), marker("k1"), result("r1", "t1"), result("r2", "t2"),
      asst("a2", "t3"), marker("k2"), result("r3", "t3"), user("u2"),
    ], "k1");
    expect(messages.map((m: any) => m.role)).toEqual(["user", "assistant", "toolResult", "user"]);
    expect(ids).toEqual([null, "a2", "r3", "u2"]);
  });

  it("keeps results whose toolCall is in the kept part", () => {
    const { ids } = map([
      sys("s0"), user("u1"), asst("a0"), user("u2"), asst("a1", "t1", "t2"), marker("k1"), result("r1", "t1"), result("r2", "t2"),
    ], "u2");
    expect(ids).toEqual([null, "u2", "a1", "r1", "r2"]);
  });

  it("sends only the summary when each kept message is an orphan result", () => {
    const { ids, messages } = map([sys("s0"), user("u1"), asst("a1", "t1"), marker("k1"), result("r1", "t1")], "k1");
    expect(messages).toEqual([summaryMsg]);
    expect(ids).toEqual([null]);
  });

  it("does not cut when the cutoff is not in the context", () => {
    const { cut, ids } = map([sys("s0"), user("u1"), asst("a1")], "GONE");
    expect(cut).toBeNull();
    expect(ids).toEqual(["u1", "a1"]);
  });
});

describe("T7: guard when the hook messages do not match pi's projection", () => {
  // Another extension's context handler can add or remove messages
  // before ACM. Positions are then unknown: tool results keep their id
  // through toolCallId, other messages get null.
  const entries = [sys("s0"), user("u1"), asst("a1", "t1"), result("r1", "t1"), user("u2"), asst("a2")];

  it("uses toolCallId for tool results and null for the rest", () => {
    const p = project(entries);
    const hook = [{ role: "user", content: "extra" }, ...hookMessages(p)];
    const tc = new Map([["t1", "r1"]]);
    expect(alignEntryIds(p, hook.length, hook, null, tc)).toEqual([null, null, null, "r1", null, null]);
  });

  it("finds the cutoff by role and timestamp", () => {
    const p = project(entries);
    const hook = [{ role: "user", content: "extra" }, ...hookMessages(p)];
    expect(slideStart(p, "u2", hook)).toBe(4);
  });

  it("does not cut when the cutoff message is not in the hook messages", () => {
    const p = project(entries);
    const hook = hookMessages(p).filter((m: any) => m.content !== "u2");
    expect(slideStart(p, "u2", hook)).toBeNull();
  });
});

describe("T6: entry types that pi projects in its own way", () => {
  it("handles a compaction with a system message and a kept range", () => {
    const compaction = {
      type: "compaction", id: "c1", summary: "old", firstKeptEntryId: "u2", tokensBefore: 10,
      systemMessage: { role: "system", content: "", sections: { p: "P" }, timestamp: ts() },
    };
    const { ids, messages } = map([sys("s0"), user("u1"), asst("a1"), user("u2"), asst("a2"), compaction, user("u3"), asst("a3")]);
    expect(messages.map((m: any) => m.role)).toEqual(["compactionSummary", "user", "assistant", "user", "assistant"]);
    expect(ids).toEqual(["c1", "u2", "a2", "u3", "a3"]);
  });

  it("gives an empty branch summary no id", () => {
    const empty = { type: "branch_summary", id: "b0", summary: "", fromId: "x" };
    const { ids } = map([sys("s0"), empty, user("u1"), asst("a1")]);
    expect(ids).toEqual(["u1", "a1"]);
  });
});

describe("T9: replay of a real branch with a failed reply", () => {
  // 36 entries around the ECONNRESET retry in a live session (01:02:55),
  // with the text removed. Entry 507c1a50 is the failed reply that pi hid.
  it("gives each tool result the entry of its toolCallId", async () => {
    const { readFileSync } = await import("node:fs");
    const lines = readFileSync(new URL("./fixtures/failed-reply-branch.jsonl", import.meta.url), "utf8").trim().split("\n");
    const entries = lines.map((l) => JSON.parse(l));
    const p = project(entries);
    const hook = hookMessages(p);
    const ids = alignEntryIds(p, hook.length, hook, null, new Map());
    const byId = new Map(entries.map((e: any) => [e.id, e]));
    let bad = 0;
    hook.forEach((m: any, i: number) => {
      const e: any = byId.get(ids[i]!);
      if (!e || (e.type === "message" ? e.message.role !== m.role : m.role !== "custom")) bad++;
      if (m.role === "toolResult" && e?.message?.toolCallId !== m.toolCallId) bad++;
    });
    expect(ids).not.toContain("507c1a50");
    expect(bad).toBe(0);
  });
});
