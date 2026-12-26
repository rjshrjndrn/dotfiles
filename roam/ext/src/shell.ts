// `!command` of a person: it runs in the folder of the agent, and its output becomes 1 entry of the session.
import { BACKGROUND_CONTEXT, type Context, PluginError } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { extPlugin } from "../plugin.ts";
import { type opener, personExec, plain, withoutSecrets } from "./sec.ts";

type Call = { command: string; id: string; hidden: boolean };
type Exec = NonNullable<ToolExecutionApi["env"]>["exec"];
const [MAX_BYTES, MAX_LINES] = [50 * 1024, 2000];
/** The end of `text`, in the limits of pi. */
const tail = (text: string) => Buffer.from(text.split("\n").slice(-MAX_LINES - 1).join("\n")).subarray(-MAX_BYTES).toString();

/** The words of pi (`bashExecutionToText`). A test compares them. */
function words(command: string, { output, exitCode, cancelled, truncated }: { output: string; exitCode: number; cancelled: boolean; truncated: boolean }) {
	const end = cancelled ? "\n\n(command cancelled)" : exitCode ? `\n\nCommand exited with code ${exitCode}` : "";
	return `Ran \`${command}\`\n${output ? `\`\`\`\n${output}\n\`\`\`` : "(no output)"}${end}${truncated ? "\n\n[Output truncated]" : ""}`;
}

export function shell(open: ReturnType<typeof opener>, person: string | undefined, emit: (value: { id: string; text: string }) => void) {
	return async ({ command, id, hidden }: Call, context: Context) => {
		const { found, durable, main } = await open(context);
		await found.ready(context);
		const at = await found.location(conversationKey(main), context);
		const env = at && (await found.env(at, context));
		if (!env) throw new PluginError(extPlugin.id("nowhere"), "This session has no folder where a command can run.");
		const exec: Exec = await personExec(command, env.exec.bind(env), durable, context);
		let [kept, isCut] = ["", false];
		const onOutput = (text: string) => {
			kept += text;
			if (kept.length > 4 * MAX_BYTES) [kept, isCut] = [kept.slice(-MAX_BYTES), true];
			emit({ id, text });
		};
		const result = await exec(command, { onOutput }, context);
		const cancelled = context.abortSignal?.aborted === true;
		if (!result.ok && !cancelled) throw new PluginError(extPlugin.id("failed"), `The command did not run: ${result.error.code}`);
		const text = tail(kept);
		const done = { output: text, truncated: isCut || text !== kept, exitCode: result.ok ? result.value.exitCode : 0 };
		const shown = withoutSecrets(command);
		const data = { command: shown, id, ...(person && { person }), ...done, output: plain(text), cancelled, at: Date.now() };
		const model = [{ role: "user" as const, content: [{ type: "text" as const, text: words(shown, data) }], timestamp: data.at }];
		// Also after Esc or a lost connection: what ran is in the session.
		const entry = { kind: extPlugin.id("shell"), data, ...(!hidden && { model }) };
		await (await durable.conversation(main, BACKGROUND_CONTEXT))?.submit({ type: "write", entry }, BACKGROUND_CONTEXT);
		return done;
	};
}
