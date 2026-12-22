// /sec exec wrapper (Sec.tla Data1/Data2/Finish). It sits between the pipe
// and pi's OutputAccumulator, so everything after it gets redacted text.

import { StringDecoder } from "node:string_decoder";
import { redactionSet, type Entry } from "./redact.ts";
import { StreamRedactor } from "./stream.ts";

/** Same shape as pi's BashOperations (dist/core/tools/bash.d.ts:38). */
export type ExecOps = {
	exec: (
		command: string,
		cwd: string,
		options: { onData: (data: Buffer) => void; signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv },
	) => Promise<{ exitCode: number | null }>;
};

export function redactingOps(base: ExecOps, live: () => Entry[]): ExecOps {
	return {
		exec: async (command, cwd, options) => {
			const snapshot = live(); // Sec.tla snap[c]: the store at call start
			const r = new StreamRedactor(() => redactionSet(snapshot, live()));
			const dec = new StringDecoder("utf8");
			const send = (s: string) => s && options.onData(Buffer.from(s));
			try {
				return await base.exec(command, cwd, { ...options, onData: (b) => send(r.push(dec.write(b))) });
			} finally {
				send(r.push(dec.end()) + r.end());
			}
		},
	};
}
