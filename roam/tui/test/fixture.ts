// Roam's real server (test build, its own temp data) with a faux model and one session. No network.
// As a program, for demo.sh: writes the address and the token to the file CONN (mode 0600) and ends on SIGTERM.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer, ids, owner as machineOwner, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { testModelProvider, testServer } from "@earendil-works/pi-roam/v1/testing";

export const slowTool = callAnswer("spike_slow", { ms: 60000 });

/** The answers go by the number of answers the conversation has; the last one repeats. No script: no model. */
export async function startRoam(script?: Parameters<typeof testModelProvider>[1]["script"]) {
	const slowplug = fileURLToPath(new URL("./slowplug/", import.meta.url));
	const server = await testServer({ plugins: [slowplug, TEST_MODEL_PROVIDER] }, context);
	const owner = await machineOwner(server, context);
	const session = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const faux = () => testModelProvider(server, { workspace: pi, by: owner, script }, context);
		const model = script && ({ provider: await faux(), model: ids.model("faux-1"), thinking: "off" } as const);
		const by = { kind: "person", person: owner.person } as const;
		const made = await makeWorkspace(things, SessionWorkspace, { workspace: pi, name: "Demo", input: model ? { model } : {}, by }, ctx);
		return sessionOf(made.workspace);
	}, context);
	const url = `ws://127.0.0.1:${server.port}/chord`;
	return { url, token: server.token(owner), session, close: () => server.close(context) };
}

if (import.meta.main) {
	const roam = await startRoam([
		...["ONE: the **first** answer.", "TWO: the second answer.", "THREE: the third answer.", slowTool],
		"FIVE: an answer after the stop.",
	]);
	const { url, token, session } = roam;
	writeFileSync(process.env.CONN!, `URL=${url}\nSESSION=${session}\nPI_ROAM_TOKEN=${token}\n`, { mode: 0o600 });
	process.on("SIGTERM", () => void roam.close().then(() => process.exit(0)));
}
