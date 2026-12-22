/**
 * /sec exec wrapper. Spec: sec-lib/model/Sec.tla (Data1/Data2 = onData
 * events, Finish = flush). The wrapper sits between the pipe and pi's
 * OutputAccumulator, so the temp log, stream updates, hooks and JSONL get
 * only redacted text.
 *
 * - Each onData chunk is decoded (UTF-8 split safe) and redacted with hold-back.
 * - The kept text is flushed before exec returns, and before an error goes up.
 * - Redaction set = store at exec start + store now.
 */
import { describe, it, expect } from "vitest";
import { redactingOps, type ExecOps } from "../sec-lib/ops.ts";
import type { Entry } from "../sec-lib/redact.ts";

const KEY = "s3cr3t-Value_42";

/** A fake exec that sends the given chunks, then resolves or throws. */
function fake(chunks: Buffer[], opts: { fail?: Error; during?: () => void } = {}): ExecOps {
	return {
		exec: async (_cmd, _cwd, { onData }) => {
			chunks.forEach((c, i) => {
				if (i === 1) opts.during?.();
				onData(c);
			});
			if (opts.fail) throw opts.fail;
			return { exitCode: 0 };
		},
	};
}

async function run(base: ExecOps, entries: () => Entry[]) {
	const got: Buffer[] = [];
	let error: unknown;
	let result: unknown;
	try {
		result = await redactingOps(base, entries).exec("cmd", "/tmp", { onData: (b: Buffer) => got.push(b) });
	} catch (e) {
		error = e;
	}
	return { text: Buffer.concat(got).toString("utf8"), result, error };
}

const e = [{ name: "K", value: KEY }];

describe("redactingOps", () => {
	it("redacts a value split over 2 chunks and keeps the result", async () => {
		const r = await run(fake([Buffer.from("a s3cr3t-"), Buffer.from("Value_42 b")]), () => e);
		expect(r.text).toBe("a [sec:K] b");
		expect(r.result).toEqual({ exitCode: 0 });
	});

	it("decodes a UTF-8 character split over 2 chunks", async () => {
		const bytes = Buffer.from("café ok");
		const r = await run(fake([bytes.subarray(0, 4), bytes.subarray(4)]), () => e);
		expect(r.text).toBe("café ok");
	});

	it("flushes the kept text before an error goes up", async () => {
		const fail = new Error("timeout:5");
		const r = await run(fake([Buffer.from(`x ${KEY.slice(0, 5)}`), Buffer.from(KEY.slice(5))], { fail }), () => e);
		expect(r.text).toBe("x [sec:K]");
		expect(r.error).toBe(fail);
	});

	it("still redacts a value removed during the call", async () => {
		let live: Entry[] = e;
		const r = await run(fake([Buffer.from("a "), Buffer.from(`${KEY} b`)], { during: () => (live = []) }), () => live);
		expect(r.text).toBe("a [sec:K] b");
	});

	it("redacts a value added during the call", async () => {
		let live: Entry[] = [];
		const r = await run(fake([Buffer.from("a "), Buffer.from(`${KEY} b`)], { during: () => (live = e) }), () => live);
		expect(r.text).toBe("a [sec:K] b");
	});

	it("passes text with no secret through unchanged", async () => {
		const r = await run(fake([Buffer.from("plain "), Buffer.from("text\n")]), () => []);
		expect(r.text).toBe("plain text\n");
	});
});
