#!/usr/bin/env node
// pi's own terminal screen on a session of Roam.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { stayConnected } from "../src/connection.mjs";
import { attach, listSessions } from "../src/link.mjs";
import { clean } from "../src/mirror.mjs";
import { takeFrom } from "../src/pi-dir.mjs";

function stop(text) {
	console.error(text);
	process.exit(1);
}
const USAGE = "Usage: PI_ROAM_TOKEN=<token> pi-roam-tui --url <ws-url> [--session <id>] [--pi-dir <folder>] [--extension <file>]...";
let args;
try {
	const extension = { type: "string", multiple: true, default: [] };
	args = parseArgs({ options: { url: { type: "string" }, session: { type: "string" }, "pi-dir": { type: "string" }, extension } }).values;
} catch (error) {
	stop(`${error.message}\n${USAGE}`);
}
const token = process.env.PI_ROAM_TOKEN;
delete process.env.PI_ROAM_TOKEN; // an editor that pi opens must not get it
if (!args.url || !token || !(args.session || process.stdin.isTTY)) stop(USAGE);

// pi reads its folder when it loads, so this comes before its import. The user's own pi folder stays out.
const temp = mkdtempSync(join(tmpdir(), "pi-roam-tui-"));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
// Without these, a signal ends the program and leaves the folder. From its screen on, pi has its own.
const early = Object.entries({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }).map(([signal, code]) => [signal, () => process.exit(code)]);
for (const [signal, quit] of early) process.on(signal, quit);
const [cwd, agentDir] = ["roam", "agent"].map((name) => join(temp, name));
for (const dir of [cwd, agentDir]) mkdirSync(dir);
let own = {};
try {
	if (args["pi-dir"] !== undefined) own = takeFrom(resolve(args["pi-dir"]), agentDir);
} catch (error) {
	stop(error.message);
}
Object.assign(process.env, { PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" });
const { InteractiveMode } = await import("@earendil-works/pi-coding-agent");
const { createTerminal } = await import("../src/runtime.mjs");
const { sessionRows } = await import("../src/actions.mjs");

if (!args.session) {
	const rows = sessionRows(await listSessions({ url: args.url, token }).catch((error) => stop(error.message)));
	if (rows.length === 0) stop("There is no session. Make one on the web page.");
	// The newest one is number 1. It is the last line, so a long list does not hide it.
	for (const [n, [label]] of [...rows.entries()].reverse()) console.log(`${n + 1}. ${label}`);
	const input = createInterface({ input: process.stdin, output: process.stdout });
	const answer = await input.question("Number of the session: ").catch(() => stop(""));
	input.close();
	args.session = rows[answer - 1]?.[1] ?? stop("This is not a number of the list.");
}
const connect = (session = args.session) => attach({ url: args.url, session, token });
const link = await connect().catch((error) => stop(error.message));
const extensions = args.extension.map((file) => resolve(file)); // pi's folder is another one
const terminal = await createTerminal({ link, cwd, agentDir, extensions, ...own }).catch((error) => stop(error.message));
process.on("exit", () => {
	console.error(`Session: ${terminal.at()}`);
	console.error(`local model calls = ${terminal.blockedCalls()}`);
	for (const text of terminal.unsent())
		console.error(`Roam did not confirm this message. Look in the session before you send it again:\n${clean(text)}`);
});
const mode = new InteractiveMode(terminal.runtime);
mode.addMessageToChat = (message, options) => InteractiveMode.prototype.addMessageToChat.call(mode, message, { ...options, populateHistory: options?.populateHistory && message.person }); // see messagesOf
for (const [signal, quit] of early) process.off(signal, quit);
await mode.init();
/** The program ends by itself. The user did not choose it, so the text in the editor must not go. */
const end = async (text) => {
	const draft = terminal.draft();
	mode.stop();
	// The extensions get their `session_shutdown`.
	await Promise.race([terminal.runtime.dispose(), sleep(1000)]).catch(() => {});
	stop(draft ? `${text}\nThis text was in the editor:\n${clean(draft)}` : text);
};
terminal.moved.then(end);
stayConnected({ link, connect, terminal }).catch((error) => end(error.message));
void terminal.start();
await mode.run();
