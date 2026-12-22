// /sec store (Sec.tla, Store = "global"). /reload loads the extension module
// again, so the Map lives on globalThis and dies with the pi process.

import type { Entry } from "./redact.ts";

export type SecStore = {
	set(name: string, value: string): void;
	get(name: string): string | undefined;
	delete(name: string): boolean;
	clear(): void;
	names(): string[];
	entries(): Entry[];
};

const KEY = Symbol.for("pi.sec.store");

function create(): SecStore {
	const map = new Map<string, string>();
	return {
		set: (n, v) => void map.set(n, v),
		get: (n) => map.get(n),
		delete: (n) => map.delete(n),
		clear: () => map.clear(),
		names: () => [...map.keys()].sort(),
		entries: () => [...map].map(([name, value]) => ({ name, value })),
	};
}

export function getStore(): SecStore {
	const g = globalThis as { [KEY]?: SecStore };
	return (g[KEY] ??= create());
}
