/**
 * /sec redaction. Spec: sec-lib/model/Sec.tla (Red: a whole value in the
 * string becomes [sec:NAME]).
 *
 * Exact match only. Forms cover the encodings that tools print by
 * themselves: base64 (curl -v Basic auth), URL, hex, JSON escapes.
 */
import { describe, it, expect } from "vitest";
import { forms, redact, redactDeep, type Entry } from "../sec-lib/redact.ts";

const KEY = "s3cr3t-Value_42";
const e: Entry[] = [{ name: "K", value: KEY }];
const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("redact", () => {
	it("replaces the raw value", () => {
		expect(redact(`token=${KEY}; again ${KEY}`, e)).toBe("token=[sec:K]; again [sec:K]");
	});

	// Prefix length 0, 1, 2 = the 3 byte offsets of the value in base64 groups.
	it.each(["", "a", "u:"])("replaces base64 after prefix %j (Basic auth)", (prefix) => {
		const header = `Authorization: Basic ${b64(prefix + KEY + ":tail")}`;
		expect(redact(header, e)).toMatch(/^Authorization: Basic [A-Za-z0-9+/]{0,4}\[sec:K\][A-Za-z0-9+/=]*$/);
	});

	it("replaces base64url", () => {
		const v = "a?>b?>c?>d?>";
		const url = Buffer.from(v).toString("base64url");
		expect(redact(`x ${url} y`, [{ name: "U", value: v }])).toBe("x [sec:U] y");
	});

	it("replaces the URL-encoded value", () => {
		const v = "p@ss w/rd+1";
		expect(redact(`q=${encodeURIComponent(v)}`, [{ name: "P", value: v }])).toBe("q=[sec:P]");
	});

	it("replaces hex in lower and upper case", () => {
		const hex = Buffer.from(KEY).toString("hex");
		expect(redact(`${hex} ${hex.toUpperCase()}`, e)).toBe("[sec:K] [sec:K]");
	});

	it("replaces the JSON-escaped value", () => {
		const v = 'ab"cd\\ef';
		expect(redact(JSON.stringify({ v }), [{ name: "J", value: v }])).toBe('{"v":"[sec:J]"}');
	});

	it("replaces the longer of 2 overlapping values first", () => {
		const two: Entry[] = [
			{ name: "SHORT", value: "abcdef12" },
			{ name: "LONG", value: "abcdef123456" },
		];
		expect(redact("abcdef123456 abcdef12", two)).toBe("[sec:LONG] [sec:SHORT]");
	});

	it("keeps text with no secret", () => {
		expect(redact("nothing here", e)).toBe("nothing here");
	});

	it("keeps text when there are no entries", () => {
		expect(redact(KEY, [])).toBe(KEY);
	});
});

describe("forms", () => {
	it("has no form shorter than 6 characters", () => {
		for (const f of forms("abcdef")) expect(f.length).toBeGreaterThanOrEqual(6);
	});

	it("has each form one time", () => {
		const f = forms(KEY);
		expect(new Set(f).size).toBe(f.length);
	});
});

describe("redactDeep", () => {
	it("redacts strings in nested objects and arrays and keeps other values", () => {
		const input = { a: KEY, b: [1, { c: `x${KEY}` }], d: null, e: true };
		expect(redactDeep(input, e)).toEqual({ a: "[sec:K]", b: [1, { c: "x[sec:K]" }], d: null, e: true });
	});

	it("does not change the input", () => {
		const input = { a: KEY };
		redactDeep(input, e);
		expect(input.a).toBe(KEY);
	});
});
