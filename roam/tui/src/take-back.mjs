// Alt+Up (../../model/TakeBack.tla): the texts of the user that wait on Roam come back to the editor.
import { drawnInput, inputAuthor, inputMentions, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { short } from "./mirror.mjs";
import { queued } from "./pump.mjs";

const saidIn = (content, entry) =>
	saidParts(content, entry)
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n"); // as Roam does for the text of a Stop
const isOf = (person, entry) => inputAuthor(entry)?.person === person && drawnInput(entry) === undefined;
const partOf = ({ type, subject, label }) => ({ kind: "mention", type, subject, label });

export class TakeBack {
	/**
	 * By the id of the item on Roam. After Roam gave a text back, only this copy is left, until the editor has it.
	 * `doubt`: a call for it had no answer, and Roam can still do that call.
	 */
	#copies = new Map();
	/** The texts that came to the editor with a warning, by branch and id: Roam can have them again. */
	#given = new Map();
	#busy = false;
	/** The texts of extensions. Roam does not tell who sent a text, and the editor holds only texts of the user. */
	extensions = new Set();
	#user;
	/**
	 * `giveBack(copies, why, mayBeSent)`: to the editor. `tell`: a notice, also after a loss. `history()`: the entries at the last attach.
	 * `sure(copy)`: the doubt of such a text ends.
	 */
	constructor({ giveBack, tell, history, sure }) {
		this.#user = { giveBack, tell, history, sure };
	}
	get size() {
		return this.#copies.size;
	}
	get isIdle() {
		return this.#copies.size + this.#given.size === 0;
	}
	texts = () => [...this.#copies.values()].map(({ text }) => text);

	/** The texts of a Stop: what Alt+Up takes, and those of extensions. */
	sort(key, returned) {
		const rest = returned.filter(({ item }) => !this.#given.has(`${key} ${item}`));
		return { own: rest.filter(({ said }) => !this.extensions.has(said)), others: rest.filter(({ said }) => this.extensions.has(said)) };
	}

	/**
	 * `person`: the id of the user. `key`: of the session and the branch. `view`, `returned`: the newest view, and the texts of a
	 * Stop. `inTime`: a limit for each call.
	 */
	async press({ person, branch, key, inTime, view, returned }) {
		if (this.#busy) return;
		this.#busy = true;
		try {
			const items = queued(view).filter(({ entry }) => isOf(person, entry));
			// pi's order.
			const inOrder = ["steer", "followUp"].flatMap((mode) => items.filter((item) => item.mode === mode));
			const waiting = inOrder.map(({ id, content, entry }) => ({ item: id, said: saidIn(content, entry), mentions: inputMentions(entry) }));
			const [queue, stopped] = [this.sort(key, waiting), this.sort(key, returned)];
			const own = [...queue.own, ...stopped.own].map(({ item, said, mentions }) => ({ item, key, text: said, mentions: [...mentions].map(partOf) }));
			const answers = await Promise.all(own.map((copy) => this.#take(copy, branch, inTime)));
			this.#tell(own, answers, queue.others.length, stopped.others.length);
		} finally {
			this.#busy = false;
		}
	}
	/** True: Roam does not have the text any more. False: it did not give it. Undefined: no answer. Or the error of a refusal. */
	async #take(copy, branch, inTime) {
		const { item } = copy;
		const before = this.#copies.get(item)?.doubt;
		this.#copies.set(item, copy);
		try {
			// A Stop moves a text from the queue to the other list.
			const has = (await inTime(branch.withdraw(item))) === "withdrawn" || (await inTime(branch.take(item)));
			if (!has && before) copy.doubt = true;
			else if (!has) this.#copies.delete(item);
			return has;
		} catch (error) {
			if (error.code !== "forbidden") return void (copy.doubt = true);
			this.#copies.delete(item);
			return error;
		}
	}
	#tell(own, answers, inQueue, stopped) {
		const { giveBack, tell } = this.#user;
		const [back, unknown] = [true, undefined].map((what) => own.filter((_copy, n) => answers[n] === what));
		for (const { item } of back) this.#copies.delete(item);
		if (back.length > 0) giveBack(back, `${back.length} messages are in the editor again. Roam does not have them.`);
		if (unknown.length > 0) tell(`Roam gave no answer for ${unknown.length} messages. A message that Roam does not have comes back to the editor.`);
		if (inQueue > 0) tell(`${inQueue} messages of an extension stay in Roam's queue.`);
		if (stopped > 0) tell(`${stopped} withdrawn messages of an extension stay on Roam.`);
		const refused = answers.find((answer) => answer instanceof Error);
		if (refused) tell(`Roam did not take back messages: ${refused.message}`);
		else if (back.length + unknown.length + inQueue + stopped === 0) tell("No message came back: Roam has none of yours in its queue.");
	}

	/** Finds the place of each text in doubt. While Roam has it in a list, a late call can still take it from there. */
	async look({ person, branch, key, inTime, view, returned }) {
		const listed = new Set([...queued(view).map(({ id }) => id), ...returned.map(({ item }) => item)]);
		const { giveBack, tell, history } = this.#user;
		const nowhere = [];
		for (const copy of this.#copies.values()) {
			const { item, text } = copy;
			if (!copy.doubt || copy.key !== key || listed.has(item)) continue;
			this.#copies.delete(item);
			// Roam gives no link from an item to its entry, only the order of the ids.
			const isIt = (entry) => entry.id > item && isOf(person, entry) && saidIn(entry.model[0].content, entry) === text;
			if ([...history(), ...view.entries].some(isIt))
				tell(`The session has the message "${short(text)}" now, so Alt+Up does not bring it. If you sent it more than 1 time, count them there.`);
			else {
				nowhere.push(copy);
				this.#given.set(`${key} ${item}`, copy);
			}
		}
		const why = "Roam did not confirm that it gave this message back. Look in the session before you send it again.";
		if (nowhere.length > 0) giveBack(nowhere, why, true);
		await Promise.all(returned.map(({ item }) => this.#end(`${key} ${item}`, branch, inTime)));
	}
	/** Roam lists a text again that came to the editor: the program takes it from there, so that it does not come 2 times. */
	async #end(id, branch, inTime) {
		const copy = this.#given.get(id);
		if (!copy || copy.asks) return;
		// Before the call: the user can have deleted the text, and the answer can be lost.
		if (copy.asks === undefined) this.#user.tell(`Roam still had this message: "${copy.text}". It came to the editor before, so it does not come again.`);
		copy.asks = true;
		// "false": another client has it, and the warning stays. After an error, the next view asks again.
		const has = await inTime(branch.take(copy.item)).catch(() => false);
		copy.asks = false;
		if (!has) return;
		this.#given.delete(id);
		this.#user.sure(copy);
	}
}
