// The images that the user pastes with Ctrl+V (../../model/Paste.tla). The label "@image 1" is in the text at once and never
// changes: pi's `setText` moves the cursor and drops the marks of long pastes. When Roam has the file, it gets its mention.
import { lstatSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { partsOf } from "./mentions.mjs";

/** The limits of Roam: for 1 image, and for the images in 1 message. It tells nothing of an image above them. */
const [MAX_MB, MAX_IMAGES] = [20, 4];
const isClipboard = (path) => dirname(path) === tmpdir() && /^pi-clipboard-[\da-f-]{36}\.\w+$/.test(basename(path));
/** The first bytes of the kinds that pi writes: png, jpeg, gif, webp. */
const IMAGE = /^(\x89PNG|\xff\xd8\xff|GIF8|RIFF.{4}WEBP)/s;
/** pi writes the file and gives its path in 1 step. */
const NEW_MS = 2000;

/** The bytes of an image that pi wrote for this paste. pi gives the text of the clipboard in the same way, and it can be such a path. */
function imageAt(path) {
	const file = isClipboard(path) && lstatSync(path, { throwIfNoEntry: false });
	if (!file || !file.isFile() || file.nlink > 1 || Date.now() - file.ctimeMs > NEW_MS) return;
	const bytes = readFileSync(path);
	return IMAGE.test(bytes.toString("latin1", 0, 12)) ? bytes : undefined;
}

export class Images {
	#last = 0;
	/** By label. `told`: the user knows that it is not in the message. `upload`: ends its upload. */
	#all = new Map();
	#user;
	/** `send(name, bytes, label, signal)`: answers the mention when Roam has the file. `tell`: a notice, also after a loss. */
	constructor({ labels, notice, tell, shut, send }) {
		this.#user = { labels, notice, tell, shut, send };
	}
	/** What goes in the text `draft` for a path from pi: a label, or "" after a notice. Undefined: it is not an image from pi. */
	paste(path, draft) {
		const bytes = imageAt(path);
		if (!bytes) return;
		rmSync(path);
		const { notice, shut } = this.#user;
		const many = new Set(this.#parts(draft).filter(({ label }) => label)).size >= MAX_IMAGES;
		const why =
			shut() ??
			(bytes.length > MAX_MB * 1024 * 1024 ? `Roam takes images up to ${MAX_MB} MB.` : many ? `Roam takes ${MAX_IMAGES} images in 1 message.` : undefined);
		if (why) return notice(`Not pasted: ${why}`) ?? "";
		let label;
		// A text from an older start of the program can have the same label.
		do label = `image ${++this.#last}`;
		while (this.#user.labels.has(label) || draft.includes(`@${label}`));
		void this.#upload(label, basename(path).replace(/^.*\./, "image."), bytes);
		return label;
	}
	async #upload(label, name, bytes) {
		const { labels, notice, tell, send } = this.#user;
		const image = { told: false, upload: new AbortController() };
		const { signal } = image.upload;
		this.#all.set(label, image);
		try {
			const mention = await send(name, bytes, label, signal);
			labels.add(mention);
			if (image.told) notice(`Roam has @${label} now.`);
			image.told = false;
		} catch (error) {
			if (!signal.aborted) tell(`@${label} did not go to Roam: ${error.message.replace(/\.$/, "")}. Delete it, and paste the image again.`);
		} finally {
			image.upload.abort();
		}
	}
	/** The labels of all images, also of a sent one: from Up, that is only words. */
	#parts = (text) => partsOf(text, [...this.#all.keys()].map((label) => ({ label })));
	has = (text) => this.#parts(text).some(({ label }) => label);
	/** An Enter on `text`: what goes to Roam. The first Enter with an image that Roam does not have calls `giveBack(why)`. */
	enter(text, mentions, giveBack) {
		const has = new Set(mentions.map(({ label }) => label));
		const parts = this.#parts(text);
		const missing = new Set(parts.map(({ label }) => label).filter((label) => label && !has.has(label)));
		const rest = parts.filter(({ label }) => !missing.has(label)).map((part) => (part.label ? `@${part.label}` : part));
		const images = [...missing].map((label) => this.#all.get(label));
		if (missing.size > 0 && (images.some(({ told }) => !told) || !rest.join("").trim())) {
			for (const image of images) image.told = true;
			const names = [...missing].map((label) => `@${label}`).join(", ");
			return giveBack(`Not sent: Roam does not have ${names}. Press Enter again to send the text without it.`);
		}
		this.drop();
		return missing.size > 0 ? rest.join("").trim() : text;
	}
	/** Their text goes to Roam, or the session changes. */
	drop() {
		for (const image of this.#all.values()) {
			image.upload.abort();
			image.told = false;
		}
	}
}
