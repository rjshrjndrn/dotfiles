// A terminal on the real server, through a proxy, with the loop that owns its link. For the tests of a loss and of a change of the session.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stayConnected } from "../src/connection.mjs";
import { attach } from "../src/link.mjs";
import { messagesOf } from "../src/mirror.mjs";
import { startRoam } from "./fixture.ts";
import { startProxy } from "./proxy.mjs";
import { openTerminal, said, until } from "./terminal.mjs";

const LOST = "The connection to Roam is lost. Trying again.";
export const AGAIN = "Connected again.";
export const CHANGES = "The session changes now.";
export const UNCONFIRMED =
	"Roam did not confirm 1 messages. They can still come. Look in the session before you send them again.";

/**
 * A server, another client on it, and a terminal behind the proxy. `role`: the terminal belongs to a person with this
 * role in the place with all sessions. `opened(link)`: after each attach, before the first read. `factories`, `extensions`: see openTerminal. `limit`: see attach.
 * `files`: path -> text; the session works in a folder with them. `signedIn`: the token is of a sign-in, as that of a user.
 * `alone`: the other client leaves, so this terminal is the only one.
 */
export async function open(t, script, { role, opened = () => {}, factories, extensions, limit, files, signedIn, alone, ...options } = {}) {
	const roam = await startRoam(script, options);
	if (files) {
		const folder = join(roam.dataDir, "work");
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(folder, path)), { recursive: true });
			writeFileSync(join(folder, path), text);
		}
		const first = await attach(roam);
		const { machine } = await first.folder();
		first.close();
		const input = { model: roam.model, location: { kind: "folder", location: { machine, folder } } };
		Object.assign(roam, { session: await roam.make("In a folder", { input }), folder, machine });
	}
	const token = role ? await roam.tokenOf(role, roam.pi) : signedIn ? (await roam.page()).token : roam.token;
	const proxy = await startProxy(roam.url);
	const peer = await attach(roam);
	let view;
	await peer.onView((v) => (view = v));
	let over = false;
	const live = {};
	const connect = async (session = roam.session) => {
		if (over) throw Object.assign(new Error("the test is over"), { refused: true });
		live.link = await attach({ url: proxy.url, token, session, heartbeat: { ping: 200, close: 2000 }, limit });
		await opened(live.link);
		return live.link;
	};
	const link = await connect();
	const terminal = await openTerminal(link, factories, extensions);
	if (alone) peer.close();
	const ended = stayConnected({ link, connect, terminal, pause: (ms) => new Promise((r) => setTimeout(r, ms / 10)) });
	t.after(async () => {
		over = true;
		proxy.close();
		await ended.catch(() => {});
		await terminal.close();
		peer.close();
		await roam.close();
	});
	const count = (text) => terminal.notices.filter((n) => n === text).length;
	return Object.assign(terminal, {
		...{ roam, proxy, peer, ended, count, live },
		/** Enter on a text or a command; it ends with the action. */
		enter(text) {
			terminal.editor.onSubmit = (own) => terminal.session.prompt(own);
			return terminal.editor.onSubmit(text);
		},
		/** The prompts of a session, as another client reads them. */
		async saidIn(session) {
			const other = await attach({ ...roam, session });
			const words = said((await other.history()).flatMap(messagesOf));
			other.close();
			return words;
		},
		send: (text) => peer.submit(text, "followUp", crypto.randomUUID()),
		onRoam: async () => said((await peer.history()).flatMap(messagesOf)),
		shown: () => said(terminal.session.messages),
		running: () => view.docs["pi.live"]?.run !== undefined,
		queue: () => view.docs["pi.inbox"]?.items ?? [],
		inbox: () => view.docs["pi.inbox"]?.items?.length ?? 0,
		lost: (n = 1) => until("the loss", () => count(LOST) === n),
		again: (n = 1) => until("the new attach", () => count(AGAIN) === n),
	});
}
