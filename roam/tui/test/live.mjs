// A terminal on the real server, through a proxy, with the loop that owns its link. For the tests of a loss and of a change of the session.
import { stayConnected } from "../src/connection.mjs";
import { attach } from "../src/link.mjs";
import { messagesOf } from "../src/mirror.mjs";
import { startRoam } from "./fixture.ts";
import { startProxy } from "./proxy.mjs";
import { openTerminal, said, until } from "./terminal.mjs";

const LOST = "The connection to Roam is lost. Trying again.";
export const AGAIN = "Connected again.";
export const UNCONFIRMED =
	"Roam did not confirm 1 messages. They can still come. Look in the session before you send them again.";

/** A server, another client on it, and a terminal behind the proxy. */
export async function open(t, script, options) {
	const roam = await startRoam(script, options);
	const proxy = await startProxy(roam.url);
	const peer = await attach(roam);
	let view;
	await peer.onView((v) => (view = v));
	let over = false;
	const connect = async () => {
		if (over) throw Object.assign(new Error("the test is over"), { refused: true });
		return attach({ ...roam, url: proxy.url, heartbeat: { ping: 200, close: 600 }, timeout: 2000 });
	};
	const link = await connect();
	const terminal = await openTerminal(link);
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
		...{ roam, proxy, peer, ended, count },
		send: (text) => peer.submit(text, "followUp", crypto.randomUUID()),
		onRoam: async () => said((await peer.history()).flatMap(messagesOf)),
		shown: () => said(terminal.session.messages),
		running: () => view.docs["pi.live"]?.run !== undefined,
		inbox: () => view.docs["pi.inbox"]?.items?.length ?? 0,
		lost: (n = 1) => until("the loss", () => count(LOST) === n),
		again: (n = 1) => until("the new attach", () => count(AGAIN) === n),
	});
}
