// A client that calls the secrets of a session, as the terminal does.
import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT as context, createHost, webSocketLink } from "@earendil-works/pi-roam/v1";
import { WebSocket } from "ws";
import { Secrets } from "../contract.ts";
import { until } from "./open.ts";

// biome-ignore-start lint/suspicious/noExplicitAny: a test client that reads Roam's values as plain data
type Roam = { url: string; session: string; token: string };
export async function hostOf(roam: Roam, token = roam.token) {
	const host = createHost({ onError: () => {} });
	await host.load([], context);
	const socket = new WebSocket(roam.url, { headers: { authorization: `Bearer ${token}` } });
	host.connect(webSocketLink(socket as any), { principal: { kind: "server" } } as any, context);
	return { host, socket };
}

export async function secretsOf(roam: Roam, token = roam.token) {
	const { host, socket } = await hostOf(roam, token);
	const held: any = host.hold(Secrets, { session: roam.session } as any, context);
	await until("the secrets", () => held.state.value.kind === "live");
	return {
		put: async (name: string, value: string): Promise<{ open: number; length: number }> => held.put({ name, value }, context),
		remove: async (name: string): Promise<boolean> => held.remove({ name }, context),
		names: async (): Promise<{ name: string; lost: boolean }[]> => held.names({}, context),
		close: () => socket.close(),
	};
}
// biome-ignore-end lint/suspicious/noExplicitAny: see above

/** A command prints this for a value that it has. The value itself must not be in a script of the model. */
export const sha = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16);
export const PROVE = `printf %s "$SEC_K" | sha256sum | cut -c1-16`;
