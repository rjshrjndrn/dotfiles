// The secrets and the commands of a session, served on its worker. The terminal imports it too, so it has only data and 1 check.
import { arr, bool, int, method, obj, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { extPlugin } from "./plugin.ts";

const MAX_BYTES = 5000;
/** Why a value is not sent. The matcher of the worker takes no form above 32767 characters, and a JSON form has up to 6 for each byte. */
export function tooLong(value: string) {
	const bytes = Buffer.byteLength(value);
	return bytes > MAX_BYTES ? `This value is too long: ${bytes} bytes. Use ${MAX_BYTES} bytes or less.` : undefined;
}

/** `lost`: the name is stored, but the worker that had the value stopped. */
export const Names = arr(obj({ name: str(), lost: bool() }));

export const Secrets = extPlugin.remote("secrets", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		/** `open`: how many characters of the value are in no part that is hidden in each form. */
		put: method(obj({ name: str(), value: str() }), obj({ open: int(), length: int() })),
		/** False: there was no such name. */
		remove: method(obj({ name: str() }), bool()),
		names: method(obj({}), Names),
	},
	// The right of an editor, as Roam's agent has it.
	ticks: { configure: { gives: ["put", "remove", "names"] } },
});

/** `!command` of a person: it runs where the agent works. The live output goes to each client with the right, by the id of the command. */
export const Shell = extPlugin.remote("shell", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		/** `hidden`: the model does not get the output (`!!command`). */
		run: method(obj({ command: str(), id: str(), hidden: bool() }), obj({ output: str(), truncated: bool(), exitCode: int() })),
	},
	events: { output: obj({ id: str(), text: str() }) },
	ticks: { configure: { gives: ["run", "output"] } },
});
