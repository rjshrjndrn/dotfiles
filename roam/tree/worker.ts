// The tree on the session's worker. A branch is a Durable fork without an owner; the active branch is the agent's `main`.
// ../model/TreeMove.tla has the steps of `move` and the reasons for their order. The question after it is in summary.ts.
// At the end: the 2 sides of a copy.
import {
	allow,
	BACKGROUND_CONTEXT,
	type Context,
	constant,
	contribute,
	defineFacet,
	deny,
	int,
	invalid,
	method,
	obj,
	opt,
	PluginError,
	type Static,
	str,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess, type EntryRecord, InboxDoc, LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { BranchList, Fill, Source, Summary, Tree } from "./contract.ts";
import { treePlugin } from "./plugin.ts";
import { Summaries } from "./summary.ts";

const LIVE = ["pending", "running", "sleeping", "waiting", "completing"] as const;
const OWNERLESS = { ownership: { kind: "ownerless" } } as const;

type Page<T> = { readonly items: readonly T[]; readonly next?: object };

/** The items of all pages of a scan. */
async function all<T>(scan: (cursor: never) => Promise<Page<T>>): Promise<T[]> {
	const items: T[] = [];
	let cursor: object | undefined;
	do {
		const page = await scan(cursor as never);
		items.push(...page.items);
		cursor = page.next;
	} while (cursor !== undefined);
	return items;
}

/** What `acm` of `../ext` adds to its extension: the entries for a copy. */
type Copier = { forCopy?: (active: readonly EntryRecord[], history: readonly EntryRecord[]) => readonly object[] };

const busy = (what: string) => new PluginError(treePlugin.id("busy"), `The session is busy: ${what}.`);

/** `ask`: the id of the question after the move; none without it. */
const Move = method(obj({ ask: opt(str()), from: ConversationKey, at: opt(int({ min: 1 })) }), ConversationKey);
/** Exists 1 time in the session. Roam makes the object of `Tree` for each person, and all persons need the same list. */
const Branches = treePlugin.local("branches", { version: 1, params: {}, members: { list: BranchList, move: Move } });

export default defineFacet((host) => {
	const summaries = new Summaries();
	contribute(host, treePlugin.id("summaries"), (self) => {
		self.contribute(HarnessPlugins, [summaries.extension]);
		// After a new load of the plugin, the calls of the old one add nothing.
		const close = () => void summaries.moved(undefined);
		self.open(async () => summaries, close);
	});
	host.serve(Branches, (_params, self) => {
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const branches = self.writable<Static<typeof BranchList>>([]);
		const open = async (ctx: Context) => {
			const found = await until(harness, (value) => value !== undefined, ctx);
			if (found === undefined) throw busy("it starts");
			return found;
		};
		/** Only `move` makes a conversation without an owner, so the list is read at the start and after each move. */
		const refresh = async (ctx: Context) => {
			const { durable } = await open(ctx);
			const found = await durable.commit((tx) => all((cursor) => tx.scanConversations({}, 1000, cursor)), ctx);
			branches.set(
				found
					.filter(({ owner }) => owner === undefined)
					.map(({ id, parent }) => ({
						conversation: conversationKey(id),
						...(parent && { parent: { conversation: conversationKey(parent.conversationId), at: parent.at } }),
					})),
			);
		};
		// Without the catch, an error here ends the worker of the session. The next move reads the list again.
		refresh(BACKGROUND_CONTEXT).catch((error) => console.error(treePlugin.id("branches"), error));

		return {
			list: self.derive([branches], ([list]) => list),
			move: async ({ ask, from, at }, ctx) => {
				const { durable, objects } = await open(ctx);
				// The check and the fork are 1 commit: no run can start between them.
				const conversation = await durable.commit(async (tx) => {
					if (!settings.value?.known) throw busy("it starts or ends");
					const main = conversationId(settings.value.main);
					if ((await tx.doc(LiveDoc, main)).run !== undefined) throw busy("a run is active");
					if ((await tx.doc(InboxDoc, main)).items.length > 0) throw busy("a message is in the queue");
					const known = await all((cursor) => tx.scanConversations({}, 1000, cursor));
					const owned = new Set(known.filter(({ owner }) => owner !== undefined).map(({ id }) => id));
					// A subagent has its own conversation, and its report (a task of the parent) goes to the `main` of that moment.
					for (const status of LIVE)
						for (const { conversationId: at, kind } of await all((cursor) =>
							tx.scanTasks({ status }, 200, cursor),
						))
							if (owned.has(at) || kind.startsWith("pi.subagents.")) throw busy("a subagent works");

					const top = known.filter(({ id }) => !owned.has(id)).map(({ id }) => id);
					const source = conversationId(from);
					if (!top.includes(source)) throw invalid("args", `tree: no conversation ${from} here`);
					const bounds = { conversationId: source, minEntryId: at as never, maxEntryId: at as never };
					if (at !== undefined && (await tx.scanEntries(bounds, 1)).items.length === 0)
						throw invalid("args", `tree: no entry ${at} in conversation ${from}`);

					// Ids are unique in a session, so 2 branches with the same newest entry have the same history.
					const leaf = await tx.latestEntryId(main);
					let to: typeof main | undefined;
					for (const id of [source, ...top]) if (to === undefined && (await tx.latestEntryId(id)) === at) to = id;
					to ??= (at === undefined ? await tx.createConversation(OWNERLESS) : await tx.forkConversation(source, at as never, OWNERLESS)).id;
					const active = () => (settings.value?.known ? conversationId(settings.value.main) : undefined);
					summaries.moved(ask === undefined ? undefined : { id: ask, from: main, leaf, to, at: at as never, main: active });
					return conversationKey(to);
				}, ctx);
				await refresh(ctx);
				const agent = withTicks(objects?.agent, "configure");
				if (agent === undefined) throw busy("its agent is not ready");
				await agent.setMain({ conversation }, ctx);
				// No wait until `main` is this key: another client can move the session again, and the wait would not end.
				return conversation;
			},
		};
	});
	host.serve(
		Tree,
		(_params, _principal, _admitted, self) => {
			const { list, move } = self.get(Branches, {});
			return { branches: () => self.derive([list], ([value]) => value), move: (target, ctx) => move(target, ctx) };
		},
		{ admit: admitBySessionAccess(Tree) },
	);
	host.serve(
		Summary,
		(_params, _principal, _admitted, self) => {
			const { move } = self.get(Branches, {});
			const harness = self.registry(SessionHarness);
			const durable = async (ctx: Context) => {
				const found = await until(harness, (value) => value !== undefined, ctx);
				if (found === undefined) throw busy("it starts");
				return found.durable;
			};
			return {
				ready: () => constant(true),
				move: ({ id, ...target }, ctx) => move({ ask: id, ...target }, ctx),
				// Not with `ctx` for the call: the end of the caller's link must not end it.
				start: async (question, ctx) => summaries.start(question, await durable(ctx), BACKGROUND_CONTEXT),
				ended: async ({ id, to, at }, ctx) => summaries.ended({ id, to: conversationId(to), at: at as never }, await durable(ctx), ctx),
				cancel: async ({ id }) => summaries.cancel(id),
				knows: async ({ id }) => summaries.knows(id),
			};
		},
		{ admit: admitBySessionAccess(Summary) },
	);
	host.serve(
		Source,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const plugins = self.registry(HarnessPlugins);
			return {
				part: async ({ conversation, at }, ctx) => {
					const found = await until(harness, (value) => value !== undefined, ctx);
					const source = await found?.durable.conversation(conversationId(conversation), ctx);
					if (!source) throw invalid("args", `fork: no conversation ${conversation} here`);
					const view = await source.context(ctx, { at: at as never }).catch((error: Error) => {
						throw invalid("args", `fork: ${error.message}`);
					});
					// Roam writes the system prompt of the new session itself.
					const entries = view.entries.filter(({ kind }) => kind !== "pi.system");
					const { forCopy } = [...plugins.value.values()].map(({ value }) => value as Copier).find((value) => typeof value.forCopy === "function") ?? {};
					try {
						const history = async () => all((cursor) => source.entries({ maxEntryId: at as never, order: "ascending" }, 500, cursor, ctx));
						if (forCopy) return forCopy(entries, await history()) as never;
					} catch (error) {
						console.error(treePlugin.id("fork"), error);
					}
					return entries as never;
				},
			};
		},
		{ admit: admitBySessionAccess(Source) },
	);
	host.serve(
		Fill,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);
			return {
				fill: async ({ entries }, ctx) => {
					const found = await until(harness, (value) => value !== undefined, ctx);
					const now = await until(settings, (value) => value?.known === true, ctx);
					if (!found || !now?.known) throw busy("it ends");
					// The check and all entries are 1 commit: a client can write here since the session was made.
					return found.durable.commit(async (tx) => {
						const main = conversationId(settings.value?.main ?? now.main);
						if ((await tx.latestEntryId(main)) !== undefined) throw busy("it is not empty");
						for (const { kind, model, data } of entries as readonly EntryRecord[])
							await tx.appendEntry(main, { kind, ...(model && { model }), ...(data !== undefined && { data }) });
						return null;
					}, ctx);
				},
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "server" ? allow({}) : deny("fill: only the server")) },
	);
});
