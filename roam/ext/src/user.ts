// What the ports share.
const told = new Set<string>();
/** Writes why a port does less, 1 time, to the log of the worker. */
export function tell(port: string, error: unknown) {
	const line = `roam/ext ${port}: ${error instanceof Error ? error.message : error}`;
	if (!told.has(line)) console.error(line);
	told.add(line);
}

/** The value of `work`, or `other` with 1 line in the log: a port never breaks what Roam does. */
export function safe<T>(port: string, work: () => T, other: T): T {
	try {
		return work();
	} catch (error) {
		tell(port, error);
		return other;
	}
}
