// The tree of a session, served on the session's worker, and the copy of a session, served on the server.
// Clients import it too, so it has data only.
import { arr, bool, int, method, obj, opt, Server, Session, SessionId, str, unknown } from "@earendil-works/pi-roam/v1";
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

/** The kind of the entry with a summary. `data`: `{ id, summary, usage }`, with the `id` of its question. */
export const SUMMARY = treePlugin.id("summary");
/** The end of a question. `why`: the reason for no summary. */
export const End = obj({ done: bool(), why: opt(str()) });

/**
 * The summary of the branch that a move leaves. `id` names the move and its question; the caller makes it. A contract of
 * its own: a change of `Tree` would take `/tree` from each older terminal.
 */
export const Summary = treePlugin.remote("summary", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { ready: bool() },
	methods: {
		/** `move` of `Tree`, and the question after it. */
		move: method(obj({ id: str({ min: 1, max: 100 }), from: ConversationKey, at: opt(int({ min: 1 })) }), ConversationKey),
		/** Calls the model of the new branch and adds 1 entry there, at `at`. Answers at the end, only 1 call for an id. */
		start: method(obj({ id: str(), instructions: opt(str({ max: 20_000 })) }), End),
		/** For a lost answer: the end of the question. One that did not start never starts after this. */
		ended: method(obj({ id: str(), to: ConversationKey, at: opt(int({ min: 1 })) }), End),
		cancel: method(obj({ id: str() })),
		/** If `start` can work. A worker forgets the question at its stop, 5 minutes after the last client left. */
		knows: method(obj({ id: str() }), bool()),
	},
	ticks: {
		read: { gives: ["ready"] },
		configure: { gives: ["read", "move", "knows", "start", "ended", "cancel"] },
	},
});

/**
 * Copies a session up to entry `at` of `conversation` into a new session beside it. `input` is that of a new session.
 * The errors `forbidden` and `invalid` tell that nothing was made. After another error, look in the list of sessions.
 */
export const Fork = treePlugin.remote("fork", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { ready: bool() },
	methods: {
		fork: method(
			obj({ session: SessionId, conversation: ConversationKey, at: int({ min: 1 }), name: str(), input: unknown() }),
			obj({ session: SessionId }),
		),
	},
});

/** What the model gets of a conversation up to entry `at`, as entries. */
export const Source = treePlugin.remote("source", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: { part: method(obj({ conversation: ConversationKey, at: int({ min: 1 }) }), unknown()) },
	ticks: { read: { gives: ["part"] } },
});

/** Puts entries in an empty session. Only the server may: a person could write false answers of the agent. */
export const Fill = treePlugin.remote("fill", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: { fill: method(obj({ entries: unknown() })) },
});
