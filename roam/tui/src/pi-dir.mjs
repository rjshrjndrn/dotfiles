// What `--pi-dir` takes from the user's own pi folder. Only this: his settings.json can also name extensions, packages and keys.
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Copies his keys to `agentDir` and reads if his screen hides the thinking. It writes nothing in `piDir`. */
export function takeFrom(piDir, agentDir) {
	const [keys, settings] = ["keybindings.json", "settings.json"].map((name) => join(piDir, name));
	if (!existsSync(keys) && !existsSync(settings)) throw new Error(`No keybindings.json and no settings.json in ${piDir}`);
	if (existsSync(keys)) copyFileSync(keys, join(agentDir, "keybindings.json"));
	if (!existsSync(settings)) return {};
	try {
		return { hideThinkingBlock: JSON.parse(readFileSync(settings, "utf8").replace(/^\uFEFF/, ""))?.hideThinkingBlock === true };
	} catch (error) {
		throw new Error(`${settings}: ${error.message}`);
	}
}
