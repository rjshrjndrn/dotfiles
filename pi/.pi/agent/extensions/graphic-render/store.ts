/**
 * Figure loads by key: each key loads once, its state is kept, and
 * `onChange` runs when a load ends so the TUI can repaint. Past `limit`,
 * the oldest settled keys drop. A pending key never drops, so a slow load
 * does not start again on each frame (R4); for a short time the size can
 * go above `limit`.
 */
export type FigureState<T> =
	| { readonly status: "pending" }
	| { readonly status: "ready"; readonly value: T }
	| { readonly status: "failed"; readonly error: string };

export class FigureStore<T> {
	private readonly entries = new Map<string, FigureState<T>>();

	constructor(
		private readonly limit: number,
		private readonly onChange: () => void,
	) {}

	get(key: string, load: () => Promise<T>): FigureState<T> {
		const known = this.entries.get(key);
		if (known) {
			// Newest use last, so the oldest drops first.
			this.entries.delete(key);
			this.entries.set(key, known);
			return known;
		}
		const pending: FigureState<T> = { status: "pending" };
		this.entries.set(key, pending);
		this.trim();
		const settle = (state: FigureState<T>) => {
			this.entries.set(key, state);
			this.trim();
			this.onChange();
		};
		load().then(
			(value) => settle({ status: "ready", value }),
			(error: unknown) => settle({ status: "failed", error: error instanceof Error ? error.message : String(error) }),
		);
		return pending;
	}

	private trim(): void {
		for (const [key, state] of this.entries) {
			if (this.entries.size <= this.limit) return;
			if (state.status !== "pending") this.entries.delete(key);
		}
	}
}
