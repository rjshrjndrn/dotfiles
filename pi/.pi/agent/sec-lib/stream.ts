// /sec stream redactor (Sec.tla, Redact = "holdback"). A pipe chunk can end
// in the middle of a value, so keep back a possible start for the next chunk.

import { matcher, redact, type Entry } from "./redact.ts";

export class StreamRedactor {
	private buf = "";

	constructor(private readonly entries: () => Entry[]) {}

	/** The text that is safe to emit now. */
	push(chunk: string): string {
		this.buf += chunk;
		const m = matcher(this.entries());
		if (!m) return this.take(this.buf.length);
		// A match that starts before cut fits in buf, so it is complete.
		let cut = Math.max(0, this.buf.length - (m.maxLen - 1));
		let out = "";
		let last = 0;
		for (const hit of this.buf.matchAll(m.re)) {
			const start = hit.index;
			if (start >= cut) break;
			const end = start + hit[0].length;
			out += `${this.buf.slice(last, start)}[sec:${m.nameOf.get(hit[0])}]`;
			last = end;
			if (end > cut) cut = end;
		}
		out += this.buf.slice(last, cut);
		this.buf = this.buf.slice(cut);
		return out;
	}

	/** The kept text, redacted. */
	end(): string {
		const out = redact(this.buf, this.entries());
		this.buf = "";
		return out;
	}

	private take(n: number): string {
		const out = this.buf.slice(0, n);
		this.buf = this.buf.slice(n);
		return out;
	}
}
