// The names after "@" in the editor: a list from Roam, and what of a text goes to Roam as a mention.
import { isDeepStrictEqual } from "node:util";

const BEFORE = String.raw`(?<=^|[\s([{<"'\x60])`;
const CLOSE = String.raw`$|[\s)\]}>"'\x60]`;
const AFTER = String.raw`(?=${CLOSE}|[.,;:!?]+(?:${CLOSE}))`;

/** The text as parts for Roam. A name that the user changed is plain words. */
export function partsOf(text, mentions) {
	if (mentions.length === 0) return [text];
	const byLabel = new Map(mentions.map((mention) => [mention.label, mention]));
	const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length).map(RegExp.escape);
	const pieces = text.split(new RegExp(`${BEFORE}@(${labels.join("|")})${AFTER}`, "u"));
	return pieces.map((piece, n) => (n % 2 ? byLabel.get(piece) : piece)).filter((piece) => piece !== "");
}

/** For the send: a name that comes again is plain words, because Roam gives the model a file for each mention. */
export const once = (parts) => parts.map((part, n) => (typeof part === "string" || parts.indexOf(part) === n ? part : `@${part.label}`));

/** The names that the user selected for the text in the editor. */
export class Labels {
	#mentions = new Map();
	add(...mentions) {
		for (const mention of mentions) this.#mentions.set(mention.label, mention);
	}
	/** Adds the names of a text that comes back; the text for the editor. The label of another name there gets a number. */
	join(text, mentions) {
		const labels = new Map();
		for (const mention of mentions) {
			const isOther = (old) => old && !isDeepStrictEqual([old.type, old.subject], [mention.type, mention.subject]);
			let { label } = mention;
			for (let n = 2; isOther(this.#mentions.get(label)); n++) label = `${mention.label} (${n})`;
			labels.set(mention, label);
			this.add({ ...mention, label });
		}
		return partsOf(text, mentions)
			.map((part) => (typeof part === "string" ? part : `@${labels.get(part)}`))
			.join("");
	}
	/** The names in `text`. */
	of = (text) => partsOf(text, [...this.#mentions.values()]).filter((part) => typeof part !== "string");
	/** The same for a text that goes away: the next one starts without names. */
	take(text) {
		const mentions = this.of(text);
		this.clear();
		return mentions;
	}
	has = (label) => this.#mentions.has(label);
	clear() {
		this.#mentions.clear();
	}
}

/**
 * pi's lists of the editor, but the names after "@" come from Roam, and Tab lists no files: pi would list those of this
 * machine. `ask(query, signal)`: the items. `take(item)`: false if the item is of an old screen.
 */
export const roamNames = (own, { ask, take }) => ({
	async getSuggestions(lines, row, column, options) {
		const before = lines[row].slice(0, column);
		const [prefix] = before.match(/(?<=^|[\s([{<\x60])@(?:"[^"]*|\S*)$/) ?? [];
		if (prefix !== undefined) return { items: await ask(prefix.replace(/^@"?/, ""), options.signal), prefix };
		const isCommand = before.trimStart().startsWith("/") && !before.includes("@") && !options.force;
		return isCommand ? own.getSuggestions(lines, row, column, options) : null;
	},
	applyCompletion(lines, row, column, item, prefix) {
		if (prefix.startsWith("@") && !take(item)) return { lines, cursorLine: row, cursorCol: column };
		return own.applyCompletion(lines, row, column, item, prefix);
	},
});
