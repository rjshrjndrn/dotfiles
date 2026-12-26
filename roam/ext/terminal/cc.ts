// /cc in the terminal: a masked prompt gives a secret to the worker of the session, for `bash` as $SEC_NAME.
// Start: pi-roam-tui --extension <this file>. The value is only in the prompt and in 1 call; pi's editor never has it.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { readClipboardText } from "../../../pi/.pi/agent/sec-lib/clipboard.ts";
import { parseSecArgs } from "../../../pi/.pi/agent/sec-lib/command.ts";
import { envName } from "../../../pi/.pi/agent/sec-lib/names.ts";
import { SecretPrompt } from "../../../pi/.pi/agent/sec-lib/prompt.ts";
import { Secrets, tooLong } from "../contract.ts";
import { inTime, openRemote } from "./remote.ts";

export default function cc(pi: ExtensionAPI) {
	pi.registerCommand("cc", {
		description: "Keep a secret in the worker's memory for bash as $SEC_NAME: /cc NAME, /cc -d NAME, /cc",
		handler: async (args, { ui }) => {
			const asked = parseSecArgs(args);
			if (asked.kind === "error") return ui.notify(asked.message, "error");
			let sent = false;
			let release = () => {};
			try {
				// Before the prompt: the session of the terminal can change while it is open.
				const secrets = await openRemote(pi, Secrets, "the secrets");
				release = () => secrets.release();
				if (asked.kind === "list") {
					const names: { name: string; lost: boolean }[] = await inTime(secrets.names({}, context));
					const shown = names.map(({ name, lost }) => envName(name) + (lost ? ` (lost: /cc ${name})` : ""));
					return ui.notify(shown.length ? `Secrets: ${shown.join(" ")}` : "No secrets.", "info");
				}
				const { name } = asked;
				if (asked.kind === "del") {
					const gone = await inTime(secrets.remove({ name }, context));
					return ui.notify(gone ? `Secret ${name} is removed.` : `No secret ${name}.`, "info");
				}
				const value = await ui.custom<string | undefined>(
					(tui, _theme, keys, done) =>
						new SecretPrompt(`Secret for ${name}`, done, {
							isPasteKey: (key) => keys.matches(key, "app.clipboard.pasteImage"),
							readClipboard: () => readClipboardText(),
							requestRender: () => tui.requestRender(),
						}),
				);
				if (value === undefined) return ui.notify("Cancelled.", "info");
				const long = tooLong(value); // Roam closes the link at a very large call
				if (long) return ui.notify(long, "error");
				sent = true;
				const { open: shows, length }: { open: number; length: number } = await inTime(secrets.put({ name, value }, context));
				const kept = `Secret $${envName(name)} is in memory. The output of tools hides its exact value. A program that changes its form can show it: the README of roam/ext has the list.`;
				if (shows === 0) return ui.notify(kept, "info");
				ui.notify(`${kept} Warning: ${shows} of ${length} characters can show also in a usual form (set -x, printf %q, JSON, URL).`, "warning");
			} catch (error) {
				const { code, message } = error as Error & { code?: string };
				// Only the worker's own refusals have a text that is safe and sure.
				const refused = !sent || code === "invalid" || code?.startsWith("roamtui.ext.");
				ui.notify(refused ? message : "It is not sure that the worker has the secret. Look with /cc.", "error");
			} finally {
				release();
			}
		},
	});
}
