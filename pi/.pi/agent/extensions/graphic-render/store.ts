/**
 * Figure loads by key: each key loads once, its state is kept, and
 * `onChange` runs when a load ends so the TUI can repaint. Oldest keys
 * drop past `limit`; a load that ends after its key dropped is ignored.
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
		while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
		const settle = (state: FigureState<T>) => {
			if (this.entries.get(key) !== pending) return;
			this.entries.set(key, state);
			this.onChange();
		};
		load().then(
			(value) => settle({ status: "ready", value }),
			(error: unknown) => settle({ status: "failed", error: error instanceof Error ? error.message : String(error) }),
		);
		return pending;
	}
}
