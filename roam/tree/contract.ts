// The tree of a session, served on the session's worker. A client and the worker import it, so it has data only.
import { arr, int, method, obj, opt, Session, SessionId } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { treePlugin } from "./plugin.ts";

/** The top-level conversations. `at` is the last entry that a branch has from its parent. */
export const BranchList = arr(
	obj({
		conversation: ConversationKey,
		parent: opt(obj({ conversation: ConversationKey, at: int({ min: 1 }) })),
	}),
);

/**
 * Makes a branch that ends at entry `at` of `from` the session's main conversation, and answers its key. Without `at`,
 * the branch is empty. It uses a branch that already ends there. A busy session refuses.
 */
export const Move = method(obj({ from: ConversationKey, at: opt(int({ min: 1 })) }), ConversationKey);

export const Tree = treePlugin.remote("tree", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { branches: BranchList },
	methods: { move: Move },
	// The names and the rights are those of Roam's agent: `setMain` is in its `configure`.
	ticks: {
		read: { gives: ["branches"] },
		configure: { gives: ["read", "move"] },
	},
});
