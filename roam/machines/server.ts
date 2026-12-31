// Stops the Codespace when no agent works there. codespace.sh has the stop, and model/Codespace.tla the rules.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pluginFile } from "@earendil-works/chord/plugins";
import { BACKGROUND_CONTEXT, contribute, type Ctx, defineFacet, idOf, PI_WORKSPACE, type PiRoamPrincipal, ThingsList, until, Workspace } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, type ConversationInfo } from "@earendil-works/pi-roam/v1/sessions";
import { SshHost } from "@earendil-works/pi-roam/v1/ssh";
import { machinesPlugin } from "./plugin.ts";

/** The name of the Codespace in ~/.ssh/config, thus the address of its machine in Roam. */
const SSH_NAME = "codespace";
const TICK = 60_000;
/** A row stays busy after a crash of its worker, and a command can hang. */
const SILENT = 3 * 3_600_000;

type Root = Ctx<PiRoamPrincipal>;
const loaded = <T>(value: T | undefined) => value !== undefined;

/** True if this conversation runs on `machine` now. */
export const worksOn = ({ location, run, lastActivityAt }: Pick<ConversationInfo, "location" | "run" | "lastActivityAt">, machine: string, now: number) =>
	location?.machine === machine && run.kind === "busy" && now - lastActivityAt < SILENT;

async function things(ctx: Root, workspace: string, kind: typeof AgentKind | typeof SshHost) {
	const { list } = await ctx.get(ThingsList, { workspace, kind: kind.name, from: "" } as never);
	return (await until(list, loaded, ctx))!.rows.filter(({ from }) => from === null);
}

async function codespace(ctx: Root) {
	const { workspace } = (await until((await ctx.get(Workspace, { workspace: PI_WORKSPACE })).info, loaded, ctx))!;
	for (const row of await things(ctx, workspace, SshHost)) {
		const thing = idOf(SshHost, row)!;
		const { address } = await ctx.get(SshHost.contract, { workspace, thing } as never);
		if ((await until(address!, loaded, ctx))!.host === SSH_NAME) return thing;
	}
	return undefined;
}

/** True if an agent of a session in `workspace`, or below it, works on `machine`. */
export async function codespaceUse(ctx: Root, machine: string, workspace: string = PI_WORKSPACE): Promise<boolean> {
	const { children, info } = await ctx.get(Workspace, { workspace } as never);
	const own = (await until(info, loaded, ctx))!.workspace;
	for (const row of await things(ctx, own, AgentKind)) {
		const { conversations } = await ctx.get(AgentKind.contract, { workspace: own, thing: idOf(AgentKind, row) } as never);
		if ((await until(conversations!, loaded, ctx))!.rows.some((conversation) => worksOn(conversation, machine, Date.now()))) return true;
	}
	for (const child of (await until(children, loaded, ctx))!.rows) if (await codespaceUse(ctx, machine, child.workspace)) return true;
	return false;
}

export default defineFacet((host) => {
	contribute(host, machinesPlugin.id("codespace"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const script = pluginFile("codespace.sh");
		let runs = false;
		// A tick that does not end tells nothing: after 3 minutes the script ends the connection, and GitHub stops the Codespace.
		const tick = async () => {
			if (runs) return;
			runs = true;
			try {
				const use = await runtime.value?.host.root(async (ctx) => {
					const machine = await codespace(ctx);
					return machine && ((await codespaceUse(ctx, machine)) ? "busy" : "idle");
				}, BACKGROUND_CONTEXT);
				if (use) await promisify(execFile)("bash", [script, "tick", use]);
			} catch (error) {
				console.error(machinesPlugin.id("codespace"), error);
			} finally {
				runs = false;
			}
		};
		self.open(
			async () => {
				void tick();
				return setInterval(tick, TICK);
			},
			(timer) => clearInterval(timer),
		);
	});
});
