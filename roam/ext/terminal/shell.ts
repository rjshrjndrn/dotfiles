// `!command` in the terminal: Roam runs it. Start: pi-roam-tui --extension <this file>.
import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { Shell } from "../contract.ts";
import { openRemote } from "./remote.ts";

export default function shell(pi: ExtensionAPI) {
	pi.on("user_bash", ({ command, excludeFromContext: hidden }) => {
		/** pi-roam-tui takes only operations with an id: its screen knows by it which entry is its own. */
		const id = randomUUID();
		const exec = async (_command: string, _cwd: string, { onData, signal }: { onData: (text: Buffer) => void; signal?: AbortSignal }) => {
			const held = await openRemote(pi, Shell, "`!command`");
			let shown = "";
			const show = (text: string) => {
				shown += text;
				onData(text as never);
			};
			const live = await held.output.on(({ value }: { value: { id: string; text: string } }) => value.id === id && show(value.text), context);
			try {
				const result = await held.run({ command, id, hidden }, signal ? withAbortSignal(signal, context) : context);
				// Roam can drop live output. The answer has all of it, or its end.
				if (result.output.startsWith(shown)) show(result.output.slice(shown.length));
				else if (!shown.endsWith(result.output)) show(`\n[Some live output did not come. The output from Roam:]\n${result.output}`);
				return { ...result, cancelled: false };
			} catch (error) {
				const { code, message } = error as Error & { code?: string };
				if (signal?.aborted || code?.startsWith("roamtui.ext.")) throw error;
				throw new Error(`The result is not known, and pi-roam did not run it again: ${message}. Look at what it did before you run it again.`);
			} finally {
				live.stop();
				held.release();
			}
		};
		return { operations: { id, exec } };
	});
}
