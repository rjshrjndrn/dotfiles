// Headless Firefox with a profile of its own, for page.mjs and acm-page.mjs.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "./terminal.mjs";

/** A tab of a new Firefox, driven by WebDriver BiDi. */
export async function openFirefox() {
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
	const keys = (words) => {
		const actions = [...words].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]);
		return command("input.performActions", { context, actions: [{ type: "key", id: "keyboard", actions }] });
	};
	return {
		open: (url) => command("browsingContext.navigate", { context, url, wait: "complete" }),
		run: async (expression) => {
			const answer = await command("script.evaluate", { expression, target: { context }, awaitPromise: true });
			if (answer.type === "exception") throw new Error(answer.exceptionDetails.text);
			return answer.result.value;
		},
		/** Types a text and Enter in the element that has the focus. */
		type: (words) => keys(`${words}\uE007`),
		keys,
		size: (width, height) => command("browsingContext.setViewport", { context, viewport: { width, height } }),
		close: async () => {
			socket.close();
			const ended = once(firefox, "exit");
			firefox.kill();
			await ended;
			rmSync(profile, { recursive: true, force: true });
		},
	};
}
