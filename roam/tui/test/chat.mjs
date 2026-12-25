// Another client of Roam. It does what the web page can do and the terminal cannot: a chat message to the people of a
// session, its folder, and who can see it.
import * as v1 from "@earendil-works/pi-roam/v1";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { WebSocket } from "ws";

const ctx = v1.BACKGROUND_CONTEXT;
export async function page({ url, token }, does) {
	const host = v1.createHost({});
	await host.load([], ctx);
	const socket = new WebSocket(url, v1.LINK_PROTOCOL, { headers: { authorization: `Bearer ${token}` } });
	host.connect(v1.webSocketLink(socket), { principal: { kind: "server" } }, ctx);
	return await does(host).finally(() => socket.close());
}
export const chat = (roam, conversation, text) =>
	page(roam, async (host) => {
		const message = { parts: [text], whenBusy: "followUp", to: "people", requestId: crypto.randomUUID() };
		await host.hold(AgentConversation, { session: roam.session, conversation }, ctx).submit(message, ctx);
	});
/** The session works in no folder. */
export const noFolder = (roam) =>
	page(roam, async (host) => {
		const things = await host.get(v1.ThingsList, { workspace: roam.session, kind: AgentKind.name, from: "" }, ctx);
		const { rows } = (await things.list.watch(ctx)).value;
		const agent = { workspace: roam.session, thing: v1.idOf(AgentKind, rows[0]) };
		await (await host.get(AgentKind.contract, agent, ctx)).moveLocation({ location: null }, ctx);
	});
/** Only its people see the session; false: all people of its place too. */
export const setPrivate = (roam, value, session = roam.session) =>
	page(roam, async (host) => (await host.get(v1.Workspace, { workspace: session }, ctx)).setPrivate({ private: value }, ctx));
