/**
 * Which kitty images one pi process keeps, and which it must send or free again.
 *
 * - Budget: only the newest `budget` ids (by first render) stay in kitty. Kitty
 *   deletes the oldest images when its store is full, and the store is shared
 *   by all panes of one kitty window, so each process keeps its part small.
 * - Focus: tmux drops passthrough while no client shows the session. Ids sent
 *   or freed while the focus is out or unknown go out again on focus-in.
 *   pi gets no focus report at startup, so the focus starts unknown.
 *
 * Disposed Image components keep their slot until newer ids push them out.
 * Pure: no pi or terminal imports.
 */
export const DEFAULT_IMAGE_BUDGET = 8;

export class ImageLedger {
	#order: number[] = [];
	#held = new Set<number>();
	#suspect = new Set<number>();
	#pendingFrees = new Set<number>();
	#focused: boolean | undefined;

	constructor(readonly budget = DEFAULT_IMAGE_BUDGET) {}

	/** Records an id on render. `frees`: ids that left the budget and that kitty holds. */
	register(id: number): { live: boolean; frees: number[] } {
		if (this.#order.includes(id)) return { live: this.#isLive(id), frees: [] };
		this.#order.push(id);
		const demoted = this.#order[this.#order.length - this.budget - 1];
		if (demoted === undefined || !this.#held.has(demoted)) return { live: true, frees: [] };
		this.#held.delete(demoted);
		this.#suspect.delete(demoted);
		if (this.#focused !== true) this.#pendingFrees.add(demoted);
		return { live: true, frees: [demoted] };
	}

	needsSend(id: number): boolean {
		return this.#isLive(id) && !this.#held.has(id);
	}

	markSent(id: number): void {
		this.#held.add(id);
		if (this.#focused !== true) this.#suspect.add(id);
	}

	/** On focus-in: ids to send again and ids to free again. */
	setFocus(focused: boolean): { resend: number[]; frees: number[] } {
		this.#focused = focused;
		if (!focused) return { resend: [], frees: [] };
		const out = { resend: [...this.#suspect], frees: [...this.#pendingFrees] };
		this.#suspect.clear();
		this.#pendingFrees.clear();
		return out;
	}

	/** Forgets all ids. Returns the ids kitty holds, to free. */
	reset(): number[] {
		const held = [...this.#held];
		if (this.#focused !== true) for (const id of held) this.#pendingFrees.add(id);
		this.#order = [];
		this.#held.clear();
		this.#suspect.clear();
		return held;
	}

	#isLive(id: number): boolean {
		const index = this.#order.indexOf(id);
		return index >= 0 && index >= this.#order.length - this.budget;
	}
}
