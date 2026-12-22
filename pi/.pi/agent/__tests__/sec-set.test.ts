/**
 * /sec redaction set. Spec: sec-lib/model/Sec.tla, RedactSet = "snap"
 * (SecLive.cfg shows that the live store alone leaks a value that the user
 * removes while a call runs).
 *
 * RS(c) = store at call start + store now.
 */
import { describe, it, expect } from "vitest";
import { redactionSet } from "../sec-lib/redact.ts";

const A = { name: "A", value: "aaaaaaaa" };
const B = { name: "B", value: "bbbbbbbb" };

describe("redactionSet", () => {
	it("keeps a value removed during the call", () => {
		expect(redactionSet([A], [])).toEqual([A]);
	});

	it("adds a value added during the call", () => {
		expect(redactionSet([], [B])).toEqual([B]);
	});

	it("keeps both values when a name gets a new value", () => {
		const A2 = { name: "A", value: "a2a2a2a2" };
		expect(redactionSet([A], [A2])).toEqual([A, A2]);
	});

	it("has each entry one time", () => {
		expect(redactionSet([A, B], [B, A])).toEqual([A, B]);
	});
});
