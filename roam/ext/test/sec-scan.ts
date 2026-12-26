// A program for sec-scan.test.ts: runs each case on a real server, then counts where the test values are. ROOT holds each
// file that the server, its worker and its commands write: the data folder, temp files, the log, and the frames of clients.
// With MODE=port, `sec` gives the values. With MODE=control, there is no port, and each command reads them from a file outside ROOT.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, withTicks } from "@earendil-works/pi-roam/v1";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { WebSocket } from "ws";
import { Shell } from "../contract.ts";
import { EXT, open, SPAWN, until } from "./open.ts";
import { hostOf, secretsOf } from "./secrets.ts";

const { ROOT = "", OUTSIDE = "", MODE } = process.env;
export const VALUES = {
	K: "hunter2-FAKE-9f8e7d6c5b4a",
	IN: "FAKE-9f8e7d6c",
	ODD: `one-FAKE "q'u$o\`te\\ .*+?^\${}()|[]\nsecond line-77`,
	NEW: "second-FAKE-value-77",
	PASS: "Tr0ub4dor9&3xampleLong",
	KEY: "-----BEGIN FAKE KEY-----\nAAAAfakefakefake1111\nBBBBfakefakefake2222\n-----END FAKE KEY-----",
};
const PARTS = ["Tr0ub4dor9", "3xampleLong", "AAAAfakefakefake1111", "BBBBfakefakefake2222"];
const port = MODE === "port";

/** The value and what Roam makes of it: JSON, JSON in JSON, UTF-16, base64 at each offset. */
function forms(value: string) {
	const json = (text: string) => JSON.stringify(text).slice(1, -1);
	const base64 = [0, 1, 2].map((k) => {
		const text = Buffer.concat([Buffer.alloc(k), Buffer.from(value)]).toString("base64").replace(/=+$/, "");
		return text.slice([0, 2, 3][k], Math.floor((8 * (k + Buffer.byteLength(value))) / 6));
	});
	const texts = [value, json(value), json(json(value)), ...base64];
	return [...new Set(texts)].flatMap((text) => [Buffer.from(text), ...(text === value ? [Buffer.from(text, "utf16le")] : [])]);
}
/** 1 pass for all forms: a slow scan lets the worker go idle, and it stops. */
const FORMS = new RegExp([...Object.values(VALUES), ...PARTS].flatMap(forms).map((form) => form.toString("latin1").replace(/[^\w ]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`)).join("|"), "g");

const frames = join(ROOT, "frames");
const views = join(ROOT, "views");
// Roam does not compress a frame (Chord can). Each frame that a client gets, before Roam's client reads it. The server is in this process too: what it gets has the
// value 1 time for each call of the person who gives it, so that is apart. It proves that the scan can read a frame.
const sent = join(OUTSIDE, "sent");
const { emit } = WebSocket.prototype;
WebSocket.prototype.emit = function (this: WebSocket & { _isServer: boolean }, name: string, ...args: unknown[]) {
	if (name === "message") appendFileSync(this._isServer ? sent : frames, Buffer.concat([Buffer.from(args[0] as Buffer), Buffer.from("\n")]));
	return emit.call(this, name, ...args);
} as never;

const LEAK = "leak.txt"; // the command itself writes the value into it
const filesIn = (folder: string): string[] =>
	readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		const path = join(folder, entry.name);
		return entry.isDirectory() ? filesIn(path) : entry.isFile() && entry.name !== LEAK && !path.includes("/node_modules/") ? [path] : [];
	});
const hits = (bytes: Buffer) => bytes.toString("latin1").match(FORMS)?.length ?? 0;
/** A worker that stops removes files of its store between the list and the read. */
const read = (path: string) => {
	try {
		return readFileSync(path);
	} catch (error) {
		if ((error as { code?: string }).code !== "ENOENT") throw error;
		return Buffer.alloc(0);
	}
};
const PLACES = ["store", "output files", "log", "frames", "views", "requests"] as const;
type Counts = Record<(typeof PLACES)[number], number>;
let dataDir = "\0";
const placeOf = (path: string) =>
	path === frames ? "frames" : path === views ? "views" : path === join(ROOT, "log") ? "log" : path.startsWith(dataDir) ? "store" : /\/roam-ext-|\/roam-requests-/.test(path) ? "requests" : "output files";
function scan(): Counts {
	const counts = Object.fromEntries(PLACES.map((place) => [place, 0])) as Counts;
	for (const path of filesIn(ROOT)) counts[placeOf(path)] += hits(read(path));
	return counts;
}

if (import.meta.main) {
	const NAMES = ["K", "IN", "ODD", "PASS", "KEY"] as const;
	const given = NAMES.map((name) => `export SEC_${name}="$(cat ${OUTSIDE}/${name})"; `).join("");
	const bash = (command: string, more = {}) => callAnswer("bash", { command: (port ? "" : given) + command, ...more });
	const nested = (command: string) => callAnswer("codemode", { code: `return await tools.bash({ command: ${JSON.stringify((port ? "" : given) + command)} })` });
	const spawn = callAnswer("codemode", { code: `try { ${SPAWN} } catch { return "no" }` });
	const change = `echo "$SEC_K"; touch ready; until [ -e next ]; do sleep 0.05; done; echo "$SEC_K"; rm ready next`;
	/** Outside the scan: the test compares it with the value. */
	const had = (name: string) => join(OUTSIDE, `had ${name}`);
	const cases: [string, ...string[]][] = [
		// First: a subagent runs this script from its start.
		["subagent", bash(`printf %s "$SEC_K" >> "${had("subagent")}"; echo "$SEC_K"; sleep 0.5`), spawn],
		["slow print", bash(`echo "$SEC_K"; sleep 1; echo end`)],
		["value in 2 chunks", bash(`printf %s "\${SEC_K:0:9}"; sleep 1; echo "\${SEC_K:9}"; sleep 1`)],
		["big output", bash(`echo "$SEC_K"; seq 1 30000; echo "$SEC_K"`)],
		["codemode", nested(`echo "$SEC_K"; sleep 1`)],
		["error text", bash(`echo "$SEC_K" >&2; exit 3`)],
		["timeout", bash(`echo "$SEC_K"; sleep 30`, { timeout: 1 })],
		["colours", bash(`echo "$SEC_K" | grep --color=always FAKE; sleep 0.5`)],
		["quotes, $, newline", bash(`echo "$SEC_ODD"; sleep 0.5`)],
		["value in a value", bash(`echo "$SEC_K$SEC_IN $SEC_IN"; sleep 0.5`)],
		["base64, JSON", bash(`printf %s "$SEC_ODD" | base64 -w0; SEC_ODD="$SEC_ODD" node -p 'JSON.stringify(process.env.SEC_ODD)'`)],
		["set -x, no quotes", bash(`set -x; : "$SEC_PASS"; set +x; echo $SEC_KEY; sleep 0.5`)],
		["file, then read", bash(`printf %s "$SEC_K" > ${LEAK}`), callAnswer("read", { path: LEAK })],
		["late print", bash(`(sleep 0.7; printf %s "$SEC_K" > "${had("late print")}"; echo "$SEC_K") & echo first`)],
		["replaced", bash(change)],
	];
	const x = await open([...cases.flatMap(([, ...calls]) => [...calls, "ok"])], port ? [EXT] : []);
	dataDir = x.roam.dataDir;
	const other = await x.on(x.roam.session); // each frame of it is in `frames`
	const viewer = await x.roam.tokenOf("viewer");
	const { attach } = await import("../../tui/src/link.mjs");
	const watcher = await attach({ url: x.roam.url, session: x.roam.session, token: viewer } as never);
	await (watcher as never as { onView(on: (view: unknown) => void): Promise<void> }).onView((view) => appendFileSync(views, `${JSON.stringify(view)}\n`));
	const secrets = port ? await secretsOf(x.roam) : undefined;
	for (const name of NAMES) await secrets?.put(name, VALUES[name]);
	// Refused: the answer and the log must not have the value.
	await secrets?.put("K", `${VALUES.K}\0`).catch(() => {});
	await secrets?.put("bad name", VALUES.K).catch(() => {});
	const table: Record<string, Counts & { done: string }> = {};
	let before = scan();
	for (const [name] of cases) {
		const run = x.say(`case ${name}`);
		if (name === "replaced") {
			const ready = () => filesIn(ROOT).filter((path) => path.endsWith("/ready"));
			await until("the first print", () => ready().length > 0);
			await secrets?.put("K", VALUES.NEW);
			writeFileSync(ready()[0].replace(/ready$/, "next"), "");
		}
		await run;
		if (name === "late print") {
			await until("the late command", () => existsSync(had(name)));
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
		const now = scan();
		const more = Object.fromEntries(PLACES.map((place) => [place, now[place] - before[place]])) as Counts;
		const last = JSON.stringify((await x.results()).at(-1));
		table[name] = { ...more, done: last };
		before = now;
	}
	if (port) {
		// A person types the value itself in a `!command`. It is in the frame of his call, and nowhere else.
		const { host, socket } = await hostOf(x.roam);
		const held = host.hold(Shell, { session: x.roam.session }, BACKGROUND_CONTEXT);
		await until("the shell", () => held.state.value.kind === "live");
		const run = (command: string) => withTicks(held, "configure")?.run({ command, id: "x", hidden: false }, BACKGROUND_CONTEXT);
		const done = [await run(`echo '${VALUES.IN}' '${VALUES.NEW}'`), await run(`ls '/none/${VALUES.NEW}'`)];
		await x.say("after the commands");
		socket.close();
		table["!command"] = { ...scan(), done: JSON.stringify(done) };
	}
	await other.history();
	appendFileSync(views, JSON.stringify(await (watcher as never as { history(): Promise<unknown> }).history()));
	const worker = x.worker();
	if (worker) process.kill(worker); // an abrupt end: what is in no commit is lost
	await new Promise((resolve) => setTimeout(resolve, 500));
	if (!port) console.error(VALUES.K); // no command writes to the log, so this proves that the scan reads it
	const total = scan();
	writeFileSync(join(OUTSIDE, "table.json"), JSON.stringify({ table, total, sent: hits(readFileSync(sent)), files: filesIn(ROOT).map((path) => [path, placeOf(path), hits(read(path))]) }));
	watcher.close();
	secrets?.close();
	await x.close();
	process.exit(0);
}
