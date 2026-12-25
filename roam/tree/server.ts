// The copy of a session, in 1 call: no client sends entries. ../model/Fork.tla has the steps and the reasons for them.
import {
	allow,
	BACKGROUND_CONTEXT,
	constant,
	defineFacet,
	deny,
	forbidden,
	PluginError,
	sessionOf,
	until,
	withAbortSignal,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { Fill, Fork, Source } from "./contract.ts";
import { treePlugin } from "./plugin.ts";

export default defineFacet((host) => {
	host.serve(
		Fork,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				ready: constant(true),
				// `ctx` is the caller: Roam checks its right to read the source and to make a session.
				fork: async ({ session, conversation, at, name, input }, ctx) => {
					const { info } = await ctx.get(Workspace, { workspace: session });
					const parent = (await until(info, (value) => value !== undefined, ctx))?.parent;
					const place = parent && (await ctx.get(Workspace, { workspace: parent }));
					if (!place || !place.makeWorkspace) throw forbidden("You have no right to make a session here.");
					const { part } = await ctx.get(Source, { session });
					const entries = await part({ conversation, at }, ctx);
					// The last wait before the make: a session made private after it is as a copy made a moment sooner.
					const source = await until(info, (value) => value !== undefined, ctx);
					const open = source?.present && !source.private;
					// Without `shared: false`, all people of the place could read the copy of a private session.
					const own = open ? input : { ...(input as object), shared: false };
					const made = await place.makeWorkspace({ kind: SessionWorkspace.name, name, input: own }, ctx);
					const copy = sessionOf(made.workspace);
					try {
						// Not with `ctx`: the end of the caller's link would stop the fill, and an empty session would stay.
						await runtime.value!.host.root(async (root) => {
							await (await root.get(Fill, { session: copy })).fill({ entries }, root);
						}, withAbortSignal(AbortSignal.timeout(30_000), BACKGROUND_CONTEXT));
					} catch (error) {
						// The fill can be done. A delete here could remove a message of another client.
						console.error(treePlugin.id("fork"), error);
						throw new PluginError(treePlugin.id("unknown"), "the new session can be empty");
					}
					return { session: copy };
				},
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "person" ? allow({}) : deny("fork: only a person")) },
	);
});
