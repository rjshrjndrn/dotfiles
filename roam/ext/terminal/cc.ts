// /cc in the terminal: a masked prompt gives a secret to the worker of the session, for `bash` as $SEC_NAME.
// Start: pi-roam-tui --extension <this file>. The value is only in the prompt and in 1 call; pi's editor never has it.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT as context, withTicks } from "@earendil-works/pi-roam/v1";
import { readClipboardText } from "../../../pi/.pi/agent/sec-lib/clipboard.ts";
import { parseSecArgs } from "../../../pi/.pi/agent/sec-lib/command.ts";
import { envName } from "../../../pi/.pi/agent/sec-lib/names.ts";
import { SecretPrompt } from "../../../pi/.pi/agent/sec-lib/prompt.ts";
import { Secrets, tooLong } from "../contract.ts";

type Hold = (contract: typeof Secrets) => ReturnType<ReturnType<typeof import("@earendil-works/pi-roam/v1").createHost>["hold"]>;
const WAIT = 5000;

/** Roam gives no answer and no error without the plugin, and after a loss. */
function inTime<T>(work: Promise<T>): Promise<T> {
	const { promise, reject } = Promise.withResolvers<never>();
	const timer = setTimeout(() => reject(new Error("Roam did not answer.")), WAIT);
	return Promise.race([work, promise]).finally(() => clearTimeout(timer));
}

export default function cc(pi: ExtensionAPI) {
	const open = async () => {
		let hold: Hold | undefined;
		pi.events.emit("pi-roam:hold", (give: Hold) => (hold = give)); // the handler runs at once
		if (!hold) throw new Error("This terminal has no way to the secrets: start it with pi-roam-tui.");
		// biome-ignore lint/suspicious/noExplicitAny: the types of a held remote are in no public name
		const held: any = hold(Secrets);
		const watch = await held.state.watch(context);
		const live = Promise.withResolvers<void>();
		const look = async () => void (held.state.value.kind === "live" && live.resolve());
		watch.start(look);
		await look();
		await inTime(live.promise).finally(() => watch.stop());
		if (!withTicks(held, "configure")) throw new Error("You have no right to configure this session, thus no right to its secrets.");
		return held;
	};
	pi.registerCommand("cc", {
		description: "Keep a secret in the worker's memory for bash as $SEC_NAME: /cc NAME, /cc -d NAME, /cc",
		handler: async (args, { ui }) => {
			const asked = parseSecArgs(args);
			if (asked.kind === "error") return ui.notify(asked.message, "error");
			let sent = false;
			let release = () => {};
			try {
				// Before the prompt: the session of the terminal can change while it is open.
				const secrets = await open();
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
				const kept = `Secret $${envName(name)} is in memory.`;
				if (shows === 0) return ui.notify(kept, "info");
				ui.notify(
					`${kept} Warning: ${shows} of ${length} characters are not hidden when a program prints the value in another form (set -x, printf %q, JSON, URL). ` +
						"Hidden in each form: only parts of 8 or more characters from A-Z a-z 0-9 . _ ~ + / = -",
					"warning",
				);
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
