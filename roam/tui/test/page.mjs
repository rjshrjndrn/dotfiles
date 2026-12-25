// Roam's own web page, open on the session while the terminal moves it. Headless Firefox with a profile of its own.
// Not in `make test`: it needs Firefox. Run it with `make page`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { attach } from "../src/link.mjs";
import { requestsOf, startRoam, TREE } from "./fixture.ts";
import { openTerminal, select, until } from "./terminal.mjs";

/** A tab of a new Firefox, driven by WebDriver BiDi. */
async function openFirefox() {
	const profile = mkdtempSync(join(tmpdir(), "roam-firefox-"));
	const args = ["--headless", "--no-remote", "--profile", profile, "--remote-debugging-port=0"];
	const firefox = spawn("firefox", args, { stdio: ["ignore", "ignore", "pipe"] });
	let log = "";
	firefox.stderr.on("data", (data) => (log += data));
	const [, address] = await until("Firefox", () => log.match(/WebDriver BiDi listening on (ws:\S+)/), 60_000);
	const socket = new WebSocket(`${address}/session`);
	await once(socket, "open");
	let last = 0;
	const answers = new Map();
	socket.onmessage = ({ data }) => {
		const answer = JSON.parse(data);
		answers.get(answer.id)?.(answer);
	};
	const command = async (method, params) => {
		const id = ++last;
		const { promise, resolve } = Promise.withResolvers();
		answers.set(id, resolve);
		socket.send(JSON.stringify({ id, method, params }));
		const answer = await promise;
		if (answer.type !== "success") throw new Error(`${method}: ${answer.message}`);
		return answer.result;
	};
	await command("session.new", { capabilities: {} });
	const { context } = await command("browsingContext.create", { type: "tab" });
	return {
		open: (url) => command("browsingContext.navigate", { context, url, wait: "complete" }),
		run: async (expression) => {
			const answer = await command("script.evaluate", { expression, target: { context }, awaitPromise: true });
			if (answer.type === "exception") throw new Error(answer.exceptionDetails.text);
			return answer.result.value;
		},
		/** Types a text and Enter in the element that has the focus. */
		type: (words) => {
			const actions = [...words, "\uE007"].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]);
			return command("input.performActions", { context, actions: [{ type: "key", id: "keyboard", actions }] });
		},
		close: async () => {
			socket.close();
			const ended = once(firefox, "exit");
			firefox.kill();
			await ended;
			rmSync(profile, { recursive: true, force: true });
		},
	};
}

test("an open page follows the terminal's move, with no reload, and it continues a copy", { timeout: 180_000 }, async (t) => {
	const roam = await startRoam(["ONE", "TWO", "THREE"], { plugins: [TREE] });
	t.after(() => roam.close());
	const link = await attach(roam);
	t.after(() => link.close());
	const terminal = await openTerminal(link);
	t.after(() => terminal.close());
	const { session } = terminal;
	await session.prompt("first words");
	await session.prompt("second words");
	await until("the tree", () => terminal.agent.hasTree);

	const firefox = await openFirefox();
	t.after(() => firefox.close());
	const { origin, path, token } = await roam.page();
	await firefox.open(`${origin}/_pi-roam/signed-in`);
	await firefox.run(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(token)})`);
	await firefox.open(`${origin}${path}`);
	/** The branch that the page shows, when its transcript has the words `yes` and not the words `no`. */
	const shows = (yes, no) =>
		firefox.run(`(() => {
			const [one, ...more] = document.querySelectorAll("[data-transcript]");
			const good = more.length === 0 && one?.textContent.includes("${yes}") && !one.textContent.includes("${no}");
			return good ? one.getAttribute("data-transcript") : "";
		})()`);
	assert.equal(await until("the first branch on the page", () => shows("second words", "third words"), 90_000), "1");
	await firefox.run("window.sameDocument = true");

	const answer = terminal.sessionManager.getEntries().find((e) => e.message?.content?.[0]?.text === "ONE");
	await select(session, answer.id);
	const branch = await until("the new branch on the page", () => shows("first words", "second words"));
	assert.equal(branch, link.main());
	assert.notEqual(branch, "1");
	await session.prompt("third words");
	assert.equal(await until("the prompt on the page", () => shows("third words", "second words")), branch);

	const type = async (words) => {
		await firefox.run(`document.querySelector("[data-composer] [contenteditable=true], [data-composer] textarea").focus()`);
		await firefox.type(words);
	};
	await type("words from the page");
	const has = async (key) => JSON.stringify(await link.branch(key).history()).includes("words from the page");
	await until("the prompt of the page on Roam", async () => (await has(branch)) || (await has("1")));
	assert.deepEqual([await has(branch), await has("1")], [true, false]);
	await until("its end in the terminal", () => !session.isStreaming && terminal.sessionManager.getEntries().length === 8);

	const left = terminal.sessionManager.getEntries().find((e) => e.message?.content?.[0]?.text === "TWO");
	await select(session, left.id);
	await until("the way back", () => link.main() === "1");
	assert.equal(await until("the branch left on the page", () => shows("second words", "third words")), "1");
	assert.equal(await firefox.run("window.sameDocument"), true);
	assert.deepEqual(terminal.notices, []);

	const { id: copy } = await link.fork({ from: "1", at: await link.branch("1").newest() }, roam.model, null);
	await firefox.open(`${origin}${(await roam.page(copy)).path}`);
	await until("the copy on the page", () => shows("second words", "third words"), 90_000);
	await type("words in the copy");
	const request = await until("the request", () => requestsOf(roam).find((text) => text.includes("words in the copy")));
	const roles = JSON.parse(request).map(({ role }) => role);
	assert.deepEqual(roles.filter((role) => role !== "system"), ["user", "assistant", "user", "assistant", "user"]);

	await firefox.open(`${origin}${path}`);
	await until("the session again", () => shows("second words", "third words"), 90_000);
	roam.summary({ text: "words of the summary" });
	terminal.user.choose = () => "Summarize";
	await select(session, answer.id);
	await until("the summary on the page", () => shows("words of the summary", "second words"));
	// The page has no own look for the entry: it shows what the model gets.
	const page = await firefox.run(`document.querySelector("[data-transcript]").innerText`);
	assert.match(page, /ONE\s+\d\d:\d\d\s+Someone\s+The following is a summary of a branch .*words of the summary/s);
});
