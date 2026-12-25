// What `--pi-dir` takes from the user's own pi folder. Only this: his settings.json can also name extensions, packages and keys.
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The bytes of a file; undefined only if nothing is there. A dead link is there. */
function read(path) {
	try {
		return readFileSync(path);
	} catch (error) {
		if (error.code === "ENOENT" && !lstatSync(path, { throwIfNoEntry: false })) return;
		throw new Error(`${path}: ${error.message}`);
	}
}

/** Copies his keys to `agentDir` and reads if his screen hides the thinking. It writes nothing in `piDir`. */
export function takeFrom(piDir, agentDir) {
	const path = join(piDir, "settings.json");
	const [keys, settings] = [read(join(piDir, "keybindings.json")), read(path)];
	if (!keys && !settings) throw new Error(`No keybindings.json and no settings.json in ${piDir}`);
	if (keys) writeFileSync(join(agentDir, "keybindings.json"), keys);
	if (!settings) return {};
	try {
		return { hideThinkingBlock: JSON.parse(settings.toString().replace(/^\uFEFF/, ""))?.hideThinkingBlock === true };
	} catch (error) {
		throw new Error(`${path}: ${error.message}`);
	}
}
