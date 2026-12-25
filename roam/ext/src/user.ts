// What the ports share: a reason in the log, and the user's own library files.
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";

const told = new Set<string>();
/** Writes why a port does less, 1 time, to the log of the worker. */
export function tell(port: string, error: unknown) {
	const [line] = `roam/ext ${port}: ${error instanceof Error ? error.message : error}`.split("\n");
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

/** The path of a file in the user's pi folder, for a file that can be missing. */
export const userPath = (path: string) => join(realpathSync(pluginFile("plugin.json")), "../../../pi/.pi/agent", path);

/** A file of the user's pi folder. Roam links the plugin's folder, so the real path is in the repository. */
export const library = (path: string) => createRequire(realpathSync(pluginFile("plugin.json")))(`../../pi/.pi/agent/${path}`);
