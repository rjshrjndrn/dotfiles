// The secrets of a session, served on its worker. The terminal imports it too, so it has data only.
import { arr, bool, method, obj, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { extPlugin } from "./plugin.ts";

/** `lost`: the name is stored, but the worker that had the value stopped. */
export const Names = arr(obj({ name: str(), lost: bool() }));

export const Secrets = extPlugin.remote("secrets", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		put: method(obj({ name: str(), value: str() })),
		/** False: there was no such name. */
		remove: method(obj({ name: str() }), bool()),
		names: method(obj({}), Names),
	},
	// The right of an editor, as Roam's agent has it.
	ticks: { configure: { gives: ["put", "remove", "names"] } },
});
