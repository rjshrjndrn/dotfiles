// How a part in the terminal gets a remote contract of the present session from pi-roam-tui.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BACKGROUND_CONTEXT as context, withTicks } from "@earendil-works/pi-roam/v1";

const WAIT = 5000;

/** Roam gives no answer and no error without the plugin, and after a loss. */
export function inTime<T>(work: Promise<T>, why = "Roam did not answer."): Promise<T> {
	const { promise, reject } = Promise.withResolvers<never>();
	const timer = setTimeout(() => reject(new Error(why)), WAIT);
	return Promise.race([work, promise]).finally(() => clearTimeout(timer));
}

/** `what`: the words for the reason why it is not possible. */
// biome-ignore lint/suspicious/noExplicitAny: the types of a held remote are in no public name
export async function openRemote(pi: ExtensionAPI, contract: object, what: string): Promise<any> {
	// biome-ignore lint/suspicious/noExplicitAny: see above
	let hold: ((contract: object) => any) | undefined;
	pi.events.emit("pi-roam:hold", (give: typeof hold) => (hold = give)); // the handler runs at once
	if (!hold) throw new Error(`This terminal has no way to ${what}: start it with pi-roam-tui.`);
	const held = hold(contract);
	const watch = await held.state.watch(context);
	const live = Promise.withResolvers<void>();
	const look = async () => void (held.state.value.kind === "live" && live.resolve());
	watch.start(look);
	await look();
	await inTime(live.promise, `Roam did not answer: its plugin roam/ext is perhaps old or not there, thus no way to ${what}.`).finally(() => watch.stop());
	if (!withTicks(held, "configure")) throw new Error(`You have no right to configure this session, thus no right to ${what}.`);
	return held;
}
