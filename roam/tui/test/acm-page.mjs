// acm on Roam's web page and on pi's terminal, both open on 1 session at the same time. The terminal is the real program in a private tmux.
// Not in `make test`: it needs Firefox and tmux. Run it with `make page`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { attach } from "../src/link.mjs";
import { serve } from "./acm-serve.ts";
import { openFirefox } from "./firefox.mjs";
import { until } from "./terminal.mjs";

const PROGRAM = fileURLToPath(new URL("../bin/pi-roam-tui.mjs", import.meta.url));
const ENTER = "\uE007";

/** The program in a tmux of its own, in a window that shows the whole session. */
function openTmux(t, { url, token, session }) {
	const folder = mkdtempSync(join(tmpdir(), "acm-tmux-"));
	// The token goes by the environment: a command line is not private.
	const env = { ...process.env, TERM: "xterm-256color", PI_ROAM_TOKEN: token, TMUX: "" };
	const tmux = (...args) => execFileSync("tmux", ["-S", join(folder, "tmux"), "-f", "/dev/null", ...args], { env, encoding: "utf8" });
	t.after(() => {
		tmux("kill-server");
		rmSync(folder, { recursive: true });
	});
	tmux("new-session", "-d", "-s", "demo", "-x", "110", "-y", "900", process.execPath, PROGRAM, "--url", url, "--session", session);
	tmux("set", "-g", "escape-time", "0");
	return {
		rows: () => tmux("capture-pane", "-p", "-t", "demo").split("\n").map((row) => row.trim()),
		has: (text) => tmux("capture-pane", "-p", "-t", "demo").includes(text),
		key: (...keys) => tmux("send-keys", "-t", "demo", ...keys),
	};
}

const ASK = "Compact this session now. Do NOT ask for confirmation.";
const SLIDE = "[acm slide] The entries before";
const WAYS = { Send: "FOUR: by Send.", "Enter, Enter": "FOUR: by 2 Enters.", "/acm, Enter, Enter": "FOUR: from the list." };

test("acm on the page and on the terminal, at the same time", { timeout: 280_000 }, async (t) => {
	const { roam, session, requests } = await serve(t, Object.values(WAYS));
	const link = await attach({ ...roam, session });
	t.after(() => link.close());
	const firefox = await openFirefox();
	t.after(() => firefox.close());
	const { origin, path, token } = await roam.page(session);
	const terminal = openTmux(t, { url: roam.url, token, session });

	const box = `document.querySelector("[data-composer] [contenteditable=true], [data-composer] textarea")`;
	const show = async (place) => {
		await firefox.open(`${origin}${place}`);
		await until("the composer", () => firefox.run(`!!${box}`), 90_000);
	};
	// The page draws only the messages in its window.
	await firefox.size(1280, 9000);
	await firefox.open(`${origin}/_pi-roam/signed-in`);
	await firefox.run(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(token)})`);
	await show(path);

	const page = async () => (await firefox.run(`document.querySelector("[data-transcript]")?.innerText ?? ""`)).split("\n").map((row) => row.trim());
	const screens = { page, terminal: async () => terminal.rows() };
	const count = (rows, text) => rows.filter((row) => (text === SLIDE ? row.startsWith(text) : row === text)).length;
	/** Both screens have each text so many times. */
	const both = async (want) => {
		for (const [screen, rows] of Object.entries(screens)) {
			const have = async () => {
				const now = await rows();
				return { screen, ...Object.fromEntries(Object.keys(want).map((text) => [text, count(now, text)])) };
			};
			const same = async () => isDeepStrictEqual(await have(), { screen, ...want });
			await until(screen, same, 60_000).catch(async () => assert.deepEqual(await have(), { screen, ...want }));
		}
	};
	const once = (...texts) => both(Object.fromEntries(texts.map((text) => [text, 1])));
	const typed = () => firefox.run(`${box}.innerText.trim()`);
	const write = async (words) => {
		await firefox.run(`${box}.focus()`);
		await firefox.keys(words);
		await until("the words in the composer", async () => (await typed()) === words);
	};
	const fromPage = async (words) => (await write(words), firefox.keys(ENTER));
	const fromTerminal = (words) => terminal.key(words, "Enter");
	const kinds = async (kind) => (await link.history()).filter((entry) => entry.kind === `roamtui.ext.acm.${kind}`).length;
	const inputs = async () => (await link.history()).filter(({ kind }) => kind === "pi.harness.input").length;
	const last = () => JSON.parse(readFileSync(requests, "utf8").trim().split("\n").at(-1)).messages.map(({ content }) => (typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("")));
	const old = ["KEEP the blue door", "ONE: a blue door.", "COUNT the lines", ASK, "TWO: 2000 lines."];

	await t.test("7: before a slide: a question from the page is on both screens", async () => {
		await fromPage("KEEP the blue door");
		await once("KEEP the blue door", "ONE: a blue door.");
	});
	await t.test("7: a question from the terminal, and the slide of its run, are on both screens", async () => {
		await fromTerminal("COUNT the lines");
		await once("COUNT the lines", "TWO: 2000 lines.");
	});
	await t.test("1: the ask and the slide note are on both screens 1 time", () => once(ASK, SLIDE));
	await t.test("2: the messages before the slide are on both screens, in the same order", async () => {
		await once(...old);
		for (const rows of Object.values(screens)) {
			const now = await rows();
			assert.deepEqual(now.filter((row) => old.includes(row)), old);
		}
		assert.equal(last().some((text) => text.startsWith("ONE:")), false, "the model has them no more");
	});
	await t.test("7: after a slide: a question from the page is on both screens", async () => {
		await fromPage("clear it");
		await once("clear it", "THREE: cleared.");
	});
	await t.test("3: a pin, a clear and a briefing are not on the screens", async () => {
		assert.deepEqual([await kinds("pin"), await kinds("clear"), await kinds("briefing")], [1, 1, 1]);
		assert.ok(last().some((text) => text.includes("The door is oak")), "the model has the briefing");
		for (const rows of Object.values(screens)) assert.doesNotMatch((await rows()).join("\n"), /The door is oak|roamtui\.ext\.acm|acm\.(pin|clear|briefing)|"add"/);
		// Each of them is a gap of 16 pixels on the page.
		const empty = await firefox.run(`JSON.stringify([...document.querySelectorAll("[data-row-key]")].filter((e) => !e.innerText.trim()).map((e) => e.offsetHeight))`);
		assert.deepEqual(JSON.parse(empty), [16, 16, 16]);
	});
	await t.test("2: a reload of the page shows the same", async () => {
		const before = await page();
		await show(path);
		await once(...old, SLIDE, "THREE: cleared.");
		assert.deepEqual((await page()).filter((row) => old.includes(row)), before.filter((row) => old.includes(row)));
	});

	const list = () => firefox.run(`[...document.querySelectorAll("[role=listbox], [data-suggestions]")].map((e) => e.innerText).join("\\n")`);
	const send = `[...document.querySelectorAll("[data-composer] button, form button")].find((b) => /send/i.test(b.getAttribute("aria-label") ?? b.innerText))`;
	const ways = {
		Send: async () => (await write("/acm-prune"), firefox.run(`${send}.click()`)),
		"Enter, Enter": async () => {
			await write("/acm-prune");
			await until("the list", async () => (await list()).includes("acm-prune"));
			await firefox.keys(ENTER);
			await until("the list closes", async () => !(await list()).includes("acm-prune"));
			await firefox.keys(ENTER);
		},
		"/acm, Enter, Enter": async () => {
			await write("/acm");
			await until("the list", async () => (await list()).includes("Prune the context now (acm)"));
			await firefox.keys(ENTER);
			await until("the command in the composer", async () => (await typed()) === "/acm-prune");
			await firefox.keys(ENTER);
		},
	};
	for (const [n, [name, way]] of Object.entries(ways).entries())
		await t.test(`4: /acm-prune on the page: ${name}`, async () => {
			const before = [await inputs(), await kinds("slide"), await kinds("pin")];
			await way();
			await once(WAYS[name]);
			await both({ "/acm-prune": n + 1, [ASK]: 1, [SLIDE]: n + 2 });
			assert.deepEqual([await inputs(), await kinds("slide"), await kinds("pin")], before.map((n) => n + 1));
		});

	await t.test("8: a handoff, then a slide: the note stays, on both screens and for the model", async () => {
		await fromPage("hand it off");
		await once("hand it off", "FIVE: from the note.");
		await fromTerminal("the next question");
		await once("the next question", "SIX: after the slide.");
		assert.equal(count(terminal.rows(), "THE NOTE: paint the door"), 1, "the terminal has the note");
		// The page shows the note of a handoff in a view of its own.
		await firefox.run(`[...document.querySelectorAll("[data-transcript-view-context]")].at(-1).click()`);
		await until("the note on the page", () => firefox.run(`document.body.innerText.includes("THE NOTE: paint the door")`));
		const has = (text) => last().filter((one) => one.startsWith("[carried:") && one.endsWith(`\n${text}`)).length;
		const texts = ["THE NOTE: paint the door", "COUNT the lines", "clear it", "hand it off", "the next question"];
		assert.deepEqual(texts.map(has), [1, 1, 1, 1, 1]);
		assert.equal(last().filter((text) => text.startsWith("[pinned:8 user]")).length, 1);
	});

	const move = async (words) => {
		fromTerminal("/tree");
		await until("the tree", () => terminal.has("Session Tree"));
		terminal.key(words);
		await until("the search", () => terminal.has(`search: ${words}`));
		terminal.key("Enter");
		await until("the question", () => terminal.has("Summarize branch?"));
		terminal.key("Enter");
		await until("the move", () => !terminal.has("Summarize branch?"));
	};
	await t.test("5: /tree to a place before the slides, and back: both screens follow", async () => {
		await move("one:");
		await both({ "KEEP the blue door": 1, "ONE: a blue door.": 1, "COUNT the lines": 0, "TWO: 2000 lines.": 0, [SLIDE]: 0 });
		await move("six:");
		await once(...old, "SIX: after the slide.");
		await both({ [SLIDE]: 5 });
	});
	await t.test("6: a copy after a slide opens on the page, and its first answer comes", async () => {
		const copy = await link.fork({ from: link.main(), at: await link.newest() }, roam.model, null);
		await show((await roam.page(copy.id)).path);
		await until("the note", async () => (await page()).includes("THE NOTE: paint the door"), 60_000);
		const rows = await page();
		assert.ok(rows.includes("KEEP the blue door"), "the question");
		assert.deepEqual(rows.filter((row) => row.includes("<sender")), []);
		await fromPage("words in the copy");
		await until("the answer", async () => (await page()).some((row) => row.startsWith("SEVEN:")), 60_000);
		for (const text of ["KEEP the blue door", "THE NOTE: paint the door", "words in the copy"]) assert.ok(last().some((one) => one.includes(text)), text);
	});
});
