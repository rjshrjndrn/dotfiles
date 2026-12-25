#!/usr/bin/env node
// pi's own terminal screen on a session of Roam.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { attach } from "../src/link.mjs";
import { clean } from "../src/mirror.mjs";

function stop(text) {
	console.error(text);
	process.exit(1);
}
const USAGE = "Usage: PI_ROAM_TOKEN=<token> pi-roam-tui --url <ws-url> --session <id>";
let args;
try {
	args = parseArgs({ options: { url: { type: "string" }, session: { type: "string" } } }).values;
} catch (error) {
	stop(`${error.message}\n${USAGE}`);
}
const token = process.env.PI_ROAM_TOKEN;
delete process.env.PI_ROAM_TOKEN; // an editor that pi opens must not get it
if (!args.url || !args.session || !token) stop(USAGE);

// pi reads its folder when it loads, so this comes before its import. The user's own pi folder stays out.
const temp = mkdtempSync(join(tmpdir(), "pi-roam-tui-"));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
const [cwd, agentDir] = ["work", "agent"].map((name) => join(temp, name));
for (const dir of [cwd, agentDir]) mkdirSync(dir);
Object.assign(process.env, { PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" });
const { InteractiveMode } = await import("@earendil-works/pi-coding-agent");
const { createTerminal } = await import("../src/runtime.mjs");

const link = await attach({ ...args, token }).catch((error) => stop(error.message));
const terminal = await createTerminal({ link, cwd, agentDir });
process.on("exit", () => {
	console.error(`local model calls = ${terminal.blockedCalls()}`);
	for (const text of terminal.agent.unanswered.values())
		console.error(`Roam did not confirm this message. Look in the session before you send it again:\n${clean(text)}`);
});
const mode = new InteractiveMode(terminal.runtime);
await mode.init();
const end = (text) => {
	mode.stop();
	stop(text);
};
link.closed.then(() => end("The connection to Roam is lost."));
terminal.moved.then(() => end("Another client moved the session. Start again."));
await terminal.start();
await mode.run();
