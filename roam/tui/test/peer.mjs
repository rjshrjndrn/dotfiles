// Another client of the session, for demo.sh. Address and token come from the file CONN.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { attach } from "../src/link.mjs";
import { messagesOf } from "../src/mirror.mjs";
import { chat } from "./chat.mjs";
import { said, until } from "./terminal.mjs";

const conn = Object.fromEntries(readFileSync(process.env.CONN, "utf8").trim().split("\n").map((line) => line.split(/=(.*)/s)));
const link = await attach({ url: conn.ROAM_URL, token: conn.PI_ROAM_TOKEN, session: conn.SESSION });
let view;
let returned;
await link.onView((v) => (view = v));
await link.onReturned((items) => (returned = items));
await until("the view", () => view && returned);
const [what, arg] = process.argv.slice(2);
/** The first branch that is not active. */
const other = async () => {
	let branches;
	link.tree.onBranches((list) => (branches = list));
	await until("the branches", () => branches);
	return branches.map((b) => b.conversation).find((key) => key !== link.main());
};
const inbox = view.docs["pi.inbox"]?.items ?? [];
const does = {
	file: async () => {
		const { folder } = await link.folder();
		mkdirSync(folder, { recursive: true });
		writeFileSync(`${folder}/${arg}`, "a file of Roam");
		return true;
	},
	send: () => link.submit(arg, "followUp", crypto.randomUUID()).then(() => true),
	chat: () => chat({ url: conn.ROAM_URL, token: conn.PI_ROAM_TOKEN, session: conn.SESSION }, link.main(), arg).then(() => true),
	/** Sets a model without a level. */
	model: async () => {
		const { provider } = await until("the models", () => link.models()[0]);
		return link.setModel({ provider, model: arg, thinking: "off" }).then(() => true);
	},
	name: () => until("the name", () => link.name() === arg),
	compact: () => link.compact().then(() => true),
	stop: () => link.abort().then(() => true),
	stray: async () => link.branch(await other()).submit(arg, "followUp", crypto.randomUUID()).then(() => true),
	move: async () => {
		const from = await other();
		return link.tree.move({ from, at: await link.branch(from).newest() });
	},
	wait: () => until(arg, async () => JSON.stringify(await link.history()).includes(arg)),
	said: async () => said((await link.history()).flatMap(messagesOf)).includes(arg),
	/** A session with this name has this prompt, and SESSION has it not. */
	other: async () => {
		const { workspace } = (await link.sessions()).find(({ name }) => name === arg);
		const one = await attach({ url: conn.ROAM_URL, token: conn.PI_ROAM_TOKEN, session: workspace });
		return said((await one.history()).flatMap(messagesOf)).includes(arg) && !(await does.said());
	},
	idle: () => view.docs["pi.live"]?.run === undefined && inbox.length === 0,
	busy: () => view.docs["pi.live"]?.tools?.length > 0,
	inbox: () => inbox.length === Number(arg),
	returned: () => until("returned", () => returned.length === Number(arg)),
	users: async () => console.log(said((await link.history()).flatMap(messagesOf)).join("|")) ?? true,
	/** The kinds of the entries of a plugin, without the part that all have, and the number of each. */
	kinds: async () => console.log(Object.entries(Object.groupBy(await link.history(), ({ kind }) => kind.replace(/^roamtui\.ext\./, ""))).filter(([kind]) => kind.startsWith(arg)).map(([kind, all]) => `${kind} ${all.length}`).sort().join(", ")) ?? true,
	/** All that a refused action could change. */
	state: async () => console.log(JSON.stringify([await link.newest(), inbox.map((i) => i.id), returned])) ?? true,
};
const ok = await does[what]();
link.close();
process.exit(ok ? 0 : 1);
