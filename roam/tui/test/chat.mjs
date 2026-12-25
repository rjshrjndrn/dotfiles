// A chat message to the people of a session, as Roam's web page sends it. The terminal itself sends none.
import * as v1 from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { WebSocket } from "ws";

export async function chat({ url, token, session }, conversation, text) {
	const ctx = v1.BACKGROUND_CONTEXT;
	const host = v1.createHost({});
	await host.load([], ctx);
	const socket = new WebSocket(url, v1.LINK_PROTOCOL, { headers: { authorization: `Bearer ${token}` } });
	host.connect(v1.webSocketLink(socket), { principal: { kind: "server" } }, ctx);
	const message = { parts: [text], whenBusy: "followUp", to: "people", requestId: crypto.randomUUID() };
	await host.hold(AgentConversation, { session, conversation }, ctx).submit(message, ctx);
	socket.close();
}
