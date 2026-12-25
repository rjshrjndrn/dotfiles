// The Roam side: one socket to one session and its branches. Public /v1 names only.
import * as v1 from "@earendil-works/pi-roam/v1";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { WebSocket } from "ws";
import { Tree } from "../../tree/contract.ts";

const ctx = v1.BACKGROUND_CONTEXT;

/** Calls on(value) now and at each change, when there is a value. */
async function follow(member, on, onError) {
	const read = () => {
		let value;
		try {
			value = member.value;
		} catch (error) {
			return onError(error);
		}
		if (value !== undefined && value !== null) on(value);
	};
	(await member.watch(ctx)).start(async () => read());
	read();
}

const readOnly = () => {
	throw new Error("you may only read this session");
};

/** Before a connection opens: without TLS, the token must not leave this machine. */
function checkAddress(url) {
	const { protocol, hostname } = URL.parse(url) ?? {};
	if (!hostname) throw new Error(`--url is not a web socket address: ${url}`);
	if (protocol !== "wss:" && !/^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname))
		throw new Error(`${protocol}//${hostname} sends the token without encryption. Use wss:// for another machine.`);
}

/** Connects and finds the main conversation. */
export async function attach({ url, token, session, timeout = 15_000 }) {
	checkAddress(url);
	let lastError;
	const onError = (error) => (lastError = error?.error ?? error);
	const host = v1.createHost({ onError });
	await host.load([], ctx);
	const headers = { authorization: `Bearer ${token}` };
	const socket = new WebSocket(url, v1.LINK_PROTOCOL, { headers });
	socket.addEventListener("error", onError);
	const closed = new Promise((resolve) => socket.addEventListener("close", () => resolve()));
	host.connect(v1.webSocketLink(socket), { principal: { kind: "server" } }, ctx);

	const first = (member, ready) =>
		new Promise((resolve, reject) => follow(member, (v) => ready(v) && resolve(v), onError).catch(reject));
	let main;
	let changed = () => {};
	const open = async () => {
		const things = host.hold(v1.ThingsList, { workspace: session, kind: AgentKind.name, from: "" }, ctx);
		const { rows } = await first(things.list, (list) => list.rows.length > 0);
		const agent = host.hold(AgentKind.contract, { workspace: session, thing: v1.idOf(AgentKind, rows[0]) }, ctx);
		await first(agent.main, (key) => {
			main = key;
			changed();
			return true;
		});
	};
	let timer;
	const late = new Promise((_, reject) => {
		const why = () => (lastError ? `: ${lastError.message ?? lastError}` : "");
		timer = setTimeout(() => reject(new Error(`Roam did not open the session ${session}${why()}`)), timeout);
	});
	const lost = closed.then(() => {
		throw new Error("Roam closed the connection. Check --url and PI_ROAM_TOKEN.");
	});
	try {
		await Promise.race([open(), late, lost]);
	} catch (error) {
		socket.close();
		throw error;
	} finally {
		clearTimeout(timer);
	}
	lost.catch(() => {}); // later, the caller looks at `closed`

	/** One conversation of the session. */
	const conversationOf = (key) => {
		const conversation = host.hold(AgentConversation, { session, conversation: key }, ctx);
		return {
			onView: (on) => follow(conversation.view, on, onError),
			// A person who may only read has no `returned`, `submit` and `abort`. Roam says so with the first view.
			onReturned: async (on) => conversation.returned && follow(conversation.returned, on, onError),
			submit: async (text, whenBusy, requestId) =>
				(conversation.submit ?? readOnly)({ parts: [text], whenBusy, requestId }, ctx),
			abort: async () => (conversation.abort ?? readOnly)(ctx),
			/** The id of the newest entry; 0 for an empty conversation. */
			newest: async () => (await conversation.entries({ order: "descending", limit: 1 }, ctx)).items[0]?.id ?? 0,
			/** The entries with the ids `minEntry` to `maxEntry`, the oldest first; all entries without them. */
			async history(minEntry, maxEntry) {
				const all = [];
				for (let more = true; more; ) {
					const page = await conversation.entries({ order: "ascending", limit: 100, minEntry, maxEntry }, ctx);
					all.push(...page.items);
					minEntry = all.at(-1)?.id + 1;
					more = page.more && page.items.length > 0;
				}
				return all;
			},
		};
	};
	const branches = new Map();
	const branch = (key) => branches.get(key) ?? branches.set(key, conversationOf(key)).get(key);
	const tree = host.hold(Tree, { session }, ctx);

	return {
		closed,
		close: () => socket.close(),
		isOpen: () => socket.readyState === WebSocket.OPEN,
		/** The key of the active branch now. A client can miss values between 2 calls of `on`. */
		main: () => main,
		onMain: (on) => (changed = on),
		branch,
		/** Without the tree plugin on the server, `on` is never called: Roam gives no answer and no error. */
		tree: {
			onBranches: (on) => void follow(tree.branches, on, onError).catch(onError),
			mayMove: () => v1.withTicks(tree, "configure") !== undefined,
			move: (target) => tree.move(target, ctx),
		},
		/** The branch that was active at the start. */
		...branch(main),
	};
}
