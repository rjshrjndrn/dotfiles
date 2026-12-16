/**
 * The body of the Image.render patch in tmux: pi's raw kitty line becomes
 * passthrough commands plus placeholder rows (see kitty-tmux.ts).
 *
 * The ImageLedger decides what kitty keeps: images outside the budget are freed
 * and drawn as a 1-row label, and a focus-in sends again what tmux dropped
 * while the session was hidden. Kitty draws placeholder cells that are already
 * on screen when the image data comes later, so a re-send needs no repaint.
 */
import { getPngDimensions, imageFallback, truncateToWidth } from "@earendil-works/pi-tui";
import { ImageLedger } from "./image-ledger.ts";
import {
	deleteCommands,
	focusChange,
	type KittyImage,
	oldImageLabel,
	parseKittyImage,
	placeholderLines,
	resizeCommands,
	transmitCommands,
} from "./kitty-tmux.ts";

type Rendered = { source: readonly string[]; image: KittyImage | undefined; state: string; lines: string[] };

export class TmuxImages {
	/** Set by each session; a free makes an old image's label show on the next frame. */
	repaint: () => void = () => {};
	readonly #ledger: ImageLedger;
	/** Image id → the image kitty holds, with the size of its virtual placement. */
	readonly #held = new Map<number, KittyImage>();
	readonly #cache = new WeakMap<object, Rendered>();

	constructor(
		private readonly write: (sequence: string) => void,
		budget?: number,
	) {
		this.#ledger = new ImageLedger(budget);
	}

	render(owner: object, lines: readonly string[], width: number): readonly string[] {
		const cached = this.#cache.get(owner);
		const image = cached?.source === lines ? cached.image : parseKittyImage(lines[0]);
		if (!image) return lines;

		const { live, frees } = this.#ledger.register(image.imageId);
		this.#free(frees);
		if (frees.length > 0) this.repaint();

		const state = live ? "live" : `old:${width}`;
		if (live) this.#place(image);
		if (cached?.source === lines && cached.state === state) return cached.lines;

		const out = live
			? placeholderLines(image.imageId, image.columns, image.rows)
			: [truncateToWidth(oldImageLabel(this.#fallback(image), this.#ledger.budget), width)];
		this.#cache.set(owner, { source: lines, image, state, lines: out });
		return out;
	}

	/** Raw terminal input: reads focus reports only, and never consumes them (pi needs them in fullscreen). */
	input(data: string): void {
		const focused = focusChange(data);
		if (focused === undefined) return;
		const { resend, frees } = this.#ledger.setFocus(focused);
		this.#free(frees);
		for (const id of resend) {
			const image = this.#held.get(id);
			if (image) this.write(transmitCommands(image));
		}
	}

	/** Frees every image this process sent. */
	shutdown(): void {
		this.#free(this.#ledger.reset());
	}

	#place(image: KittyImage): void {
		const id = image.imageId;
		if (this.#ledger.needsSend(id)) {
			this.write(transmitCommands(image));
			this.#ledger.markSent(id);
			this.#held.set(id, image);
			return;
		}
		const previous = this.#held.get(id);
		if (previous && (previous.columns !== image.columns || previous.rows !== image.rows)) {
			this.write(resizeCommands(image));
			this.#held.set(id, image);
		}
	}

	#free(ids: number[]): void {
		for (const id of ids) {
			this.write(deleteCommands(id));
			this.#held.delete(id);
		}
	}

	#fallback(image: KittyImage): string {
		return imageFallback("image/png", getPngDimensions(image.data) ?? undefined);
	}
}
