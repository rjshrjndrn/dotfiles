// Roam's test server with the 3 plugins, a session in a git repo with 1 project note, and a faux model that uses acm.
// As a program, for acm.sh: it writes the address, a token and the file of the requests to the file CONN (mode 0600), and ends on SIGTERM.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { forward } from "../../ext/test/forward.ts";
import { EXT, open } from "../../ext/test/open.ts";
import { ProjectMemoryBridge } from "../../../pi/.pi/agent/acm-lib/project-memory-bridge.ts";
import { TREE } from "./fixture.ts";

const GATE = fileURLToPath(new URL("../../tla-gate/", import.meta.url));
const TEMPLATE = fileURLToPath(new URL("../../ext/prompts/acm-prune.md", import.meta.url));
/** 2 results of 8,900 characters. A request counts 16 times its size, so this is about 60 % of the window: above the limit of acm. */
const LARGE = callsAnswer(Array(2).fill({ tool: "bash", args: { command: "seq 1 2000" } }));
const bash = (command: string) => callAnswer("bash", { command });
/** Entry 8 is the first message of the person. */
const PRUNE = [callAnswer("acm_map", {}), callAnswer("acm_pin", { ids: [8], action: "pin" }), callAnswer("acm_slide", { keepMinutes: 0 })];
const CLEAR = callAnswer("codemode", { code: "return String(await tools.acm_clear({}))" });
const scriptOf = (prunes: string[]) => [
	...["ONE: a blue door.", LARGE, bash("echo WORK"), ...PRUNE, "TWO: 2000 lines."],
	...[bash("seq 1 300"), CLEAR, "THREE: cleared."],
	...prunes.flatMap((answer) => [...PRUNE, answer]),
	...[callAnswer("handoff", { text: "THE NOTE: paint the door" }), "FIVE: from the note."],
	...[callAnswer("acm_slide", { keepMinutes: 0 }), "SIX: after the slide."],
	...Array(20).fill("SEVEN: the next answer."),
];

/** `prunes`: the last answer of each prune by hand. */
export async function serve(t: Pick<TestContext, "after">, prunes = ["FOUR: pruned."]) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "acm-screen-")));
	t.after(() => rmSync(root, { recursive: true }));
	execFileSync("git", ["init", "-q", root]);
	mkdirSync(join(root, ".pi/prompts"), { recursive: true });
	writeFileSync(join(root, ".pi/prompts/acm-prune.md"), readFileSync(TEMPLATE));
	const notes = new ProjectMemoryBridge({});
	await notes.onSessionStart({ sessionId: "a session of pi", cwd: root, gitRoot: root });
	await notes.saveUserNote("The door is oak");
	await notes.onSessionShutdown();
	const x = await open(scriptOf(prunes), [EXT, TREE, GATE, forward(t as TestContext, 16)]);
	t.after(() => x.close());
	const { machine } = await x.link.folder();
	const session = await x.roam.make("Demo", { input: { model: x.roam.model, location: { kind: "folder", location: { machine, folder: root } } } });
	return { ...x, session, requests: process.env.EXT_SPY as string };
}

if (import.meta.main) {
	const last: (() => unknown)[] = [];
	const { roam, session, requests } = await serve({ after: (work: () => unknown) => void last.unshift(work) } as never);
	const { token } = await roam.page(session);
	const conn = { URL: roam.url, ROAM_URL: roam.url, SESSION: session, PI_ROAM_TOKEN: token, REQUESTS: requests };
	writeFileSync(process.env.CONN!, Object.entries(conn).map(([name, value]) => `${name}=${value}\n`).join(""), { mode: 0o600 });
	process.on("SIGTERM", async () => {
		for (const work of last) await work();
		process.exit(0);
	});
}
