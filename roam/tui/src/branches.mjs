// The branches of a Roam session in pi's session tree. A fork keeps the ids of the old entries, and ids are unique in a
// session. So each Roam entry has one place in pi's tree, whichever branch gives it first.
import { messagesOf } from "./mirror.mjs";

export class Branches {
	#pi;
	/** Roam entry id -> pi's leaf after it. An entry without a message has the leaf of the entry before it. */
	#leaves = new Map();
	/** pi's leaf -> the newest Roam entry with it, and the branch that gave it. */
	#places = new Map();
	#newest = new Map();
	/** The last entry that a branch has from its parent. */
	#starts = new Map();

	constructor(sessionManager) {
		this.#pi = sessionManager;
	}

	/** The ids of all entries in the tree. */
	ids = () => [...this.#leaves.keys()];
	/** Tells where a branch starts, before its first entry comes. */
	start = (key, at) => this.#starts.set(key, at);
	/** The id of the newest entry of a branch here; 0 for none. */
	newest(key) {
		const start = this.#starts.get(key);
		return this.#newest.get(key) ?? (this.#leaves.has(start) ? start : 0);
	}

	/** Notes an entry of `key` that is at pi's leaf now. */
	note(key, id) {
		const leaf = this.#pi.getLeafId();
		this.#leaves.set(id, leaf);
		this.#newest.set(key, id);
		if ((this.#places.get(leaf)?.from ?? key) === key) this.#places.set(leaf, { from: key, at: id });
	}

	/** Puts a message at pi's leaf. A select in /tree of a chat, as a "message", goes after it: pi gives no text to the editor. */
	put(message) {
		if (message.role !== "branchSummary") return this.#pi.appendMessage(message);
		return this.#pi.branchWithSummary(this.#pi.getLeafId(), message.summary, undefined, undefined, message.usage);
	}

	/** Puts entries of `key` in the tree, after its entry `after`. pi stays at its place. */
	add(key, entries, after) {
		const place = this.#pi.getLeafId();
		this.#go(this.#leaves.get(after) ?? null);
		for (const entry of entries) {
			if (this.#leaves.has(entry.id)) this.#go(this.#leaves.get(entry.id));
			else {
				for (const message of messagesOf(entry)) this.put(message);
				this.note(key, entry.id);
			}
		}
		this.#newest.set(key, entries.at(-1)?.id ?? after ?? 0);
		this.#go(place);
	}
	/** Moves pi to the newest entry of a branch. */
	show = (key) => this.#go(this.#leaves.get(this.newest(key)) ?? null);
	#go(leaf) {
		if (leaf === null) this.#pi.resetLeaf();
		else this.#pi.branch(leaf);
	}

	/** Where a select of a pi entry goes: a user message comes back to the editor, so the branch ends before it. */
	target(piId) {
		const { message, parentId } = this.#pi.getEntry(piId);
		const leaf = message?.role === "user" ? parentId : piId;
		const place = this.#places.get(leaf);
		if (place === undefined && leaf !== null) throw new Error("no branch can end there");
		return place ?? { from: this.#newest.keys().next().value };
	}
}
