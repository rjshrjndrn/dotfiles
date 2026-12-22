/**
 * /sec stream redactor. Spec: sec-lib/model/Sec.tla, Redact = "holdback"
 * (SecChunk.cfg shows that a chunk-by-chunk redactor leaks a value that a
 * pipe boundary splits).
 *
 * - push returns only text that is safe now. It keeps back at most
 *   maxLen - 1 characters, which can be the start of a value.
 * - end returns the kept text, redacted.
 * - For any split of the input, the joined output = redact(whole input).
 */
import { describe, it, expect } from "vitest";
import { StreamRedactor } from "../sec-lib/stream.ts";
import { redact, forms, type Entry } from "../sec-lib/redact.ts";

const KEY = "s3cr3t-Value_42";
const e: Entry[] = [{ name: "K", value: KEY }];

function run(chunks: string[], entries: () => Entry[]): string {
	const r = new StreamRedactor(entries);
	return chunks.map((c) => r.push(c)).join("") + r.end();
}

describe("StreamRedactor", () => {
	it("redacts a value split over 2 chunks", () => {
		expect(run(["a s3cr3t-", "Value_42 b"], () => e)).toBe("a [sec:K] b");
	});

	it("redacts a value sent one character at a time", () => {
		expect(run([...`x${KEY}y`], () => e)).toBe("x[sec:K]y");
	});

	it("never emits a whole raw value or a raw start of one at a chunk end", () => {
		const r = new StreamRedactor(() => e);
		const out = r.push(`log ${KEY.slice(0, 10)}`);
		expect(out).not.toContain(KEY.slice(0, 10));
	});

	it("keeps back less than the longest form", () => {
		const max = Math.max(...forms(KEY).map((f) => f.length));
		const r = new StreamRedactor(() => e);
		const input = "z".repeat(100);
		expect(r.push(input).length).toBe(100 - (max - 1));
	});

	it("flushes the kept text at the end", () => {
		const r = new StreamRedactor(() => e);
		r.push("short");
		expect(r.end()).toBe("short");
		expect(r.end()).toBe("");
	});

	it("passes text through and keeps nothing when there are no entries", () => {
		const r = new StreamRedactor(() => []);
		expect(r.push("abc")).toBe("abc");
		expect(r.end()).toBe("");
	});

	it("matches redact(whole) for random splits", () => {
		const two: Entry[] = [...e, { name: "B", value: "other-secret-77" }];
		const b64 = Buffer.from(`u:${KEY}`).toString("base64");
		const whole = `start ${KEY} mid ${b64} other-secret-77 ${KEY}${KEY} end`;
		let seed = 7;
		const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
		for (let t = 0; t < 300; t++) {
			const chunks: string[] = [];
			for (let i = 0; i < whole.length; ) {
				const n = 1 + Math.floor(rnd() * 12);
				chunks.push(whole.slice(i, i + n));
				i += n;
			}
			expect(run(chunks, () => two)).toBe(redact(whole, two));
		}
	});

	it("reads the entries again on each push", () => {
		let list: Entry[] = [];
		const r = new StreamRedactor(() => list);
		const a = r.push("before ");
		list = e;
		expect(a + r.push(`${KEY} after`) + r.end()).toBe("before [sec:K] after");
	});
});
