import { describe, it, expect } from "vitest";
import { hashMessages, firstChangedIndex } from "../acm-lib/prefix-diff.ts";

const u = (t: string) => ({ role: "user", content: [{ type: "text", text: t }] });
const a = (t: string) => ({ role: "assistant", content: [{ type: "text", text: t }] });

describe("prefix-diff", () => {
  it("hashes equal messages to equal values", () => {
    expect(hashMessages([u("x")])).toEqual(hashMessages([u("x")]));
  });

  it("hashes different content to different values", () => {
    expect(hashMessages([u("x")])[0]).not.toBe(hashMessages([u("y")])[0]);
  });

  it("returns -1 when the new request only appends", () => {
    const prev = hashMessages([u("a"), a("b")]);
    const next = hashMessages([u("a"), a("b"), u("c")]);
    expect(firstChangedIndex(prev, next)).toBe(-1);
  });

  it("returns the index of the first changed message", () => {
    const prev = hashMessages([u("a"), a("b"), u("c")]);
    const next = hashMessages([u("a"), a("B"), u("c"), a("d")]);
    expect(firstChangedIndex(prev, next)).toBe(1);
  });

  it("returns 0 when the first message changes", () => {
    const prev = hashMessages([u("<acm-context>1 cached</acm-context>hi")]);
    const next = hashMessages([u("<acm-context>2 cached</acm-context>hi"), a("x")]);
    expect(firstChangedIndex(prev, next)).toBe(0);
  });

  it("returns the new length when the request shrinks without other change", () => {
    const prev = hashMessages([u("a"), a("b"), u("c")]);
    const next = hashMessages([u("a"), a("b")]);
    expect(firstChangedIndex(prev, next)).toBe(2);
  });

  it("returns -1 when there is no previous request", () => {
    expect(firstChangedIndex([], hashMessages([u("a")]))).toBe(-1);
  });
});
