// The project notes of acm: pi's own file `<git root>/.pi/memory.db`, through pi's own library.
import type { Context, StoreSelf } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type HookApi, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Git from "../../../pi/.pi/agent/acm-lib/git-root.ts";
import type * as Memory from "../../../pi/.pi/agent/acm-lib/project-memory-bridge.ts";
import { KIND } from "./acm-view.ts";
import { library, tell } from "./user.ts";

type Api = Pick<HookApi, "conversationId">;
type Args = { note: string; files?: string[]; ttlDays?: number; query?: string; ids?: string[]; confirm?: boolean; apply?: boolean; maxAgeDays?: number };
const OPEN_MS = 1000;
const LISTED = 20;
const LOCAL = "node:local";

export function notes(self: Pick<StoreSelf, "registry">, load = library) {
	const harness = self.registry(SessionHarness);
	const runtime = self.registry(WorkerRuntime);

	async function envOf(api: Api, context: Context) {
		const location = await harness.value?.location(conversationKey(api.conversationId), context);
		return location && (await harness.value?.env(location, context));
	}
	/** The folder of a conversation, if it is on this machine. */
	async function folder(api: Api, context: Context) {
		const env = await envOf(api, context);
		return env?.id === LOCAL ? env.cwd : undefined;
	}
	/** The notes of the folder of a conversation, or the reason that there are none. */
	async function store(api: Api, context: Context) {
		const env = await envOf(api, context);
		if (!env) return "this conversation has no folder";
		if (env.id !== LOCAL) return "the folder is on another machine";
		const { detectRepoRootUncached, detectWorktreeRoot } = load("acm-lib/git-root.ts") as typeof Git;
		const gitRoot = detectRepoRootUncached(env.cwd);
		if (!gitRoot) return "the folder is not in a git repository";
		const found = new (load("acm-lib/project-memory-bridge.ts") as typeof Memory).ProjectMemoryBridge({});
		found.setWorktreeRoot(detectWorktreeRoot(env.cwd) ?? gitRoot);
		// The library waits for a lock only after its first command, so 2 opens of a new file at the same time can fail.
		for (const end = Date.now() + OPEN_MS; ; await new Promise((resolve) => setTimeout(resolve, 50))) {
			await found.onSessionStart({ sessionId: String(runtime.value?.session), cwd: env.cwd, gitRoot });
			if (found.isReady()) return found;
			if (Date.now() > end) throw new Error(`${gitRoot}/.pi/memory.db is locked or broken`);
		}
	}
	async function use<T>(api: Api, context: Context, work: (store: Memory.ProjectMemoryBridge) => Promise<T>) {
		const found = await store(api, context);
		return typeof found === "string" ? { reason: `Project notes are not available here: ${found}.` } : { result: await work(found).finally(() => found.onSessionShutdown()) };
	}
	/** All notes, the newest first, or the reason that there are none. */
	const all = (api: Api, context: Context) => use(api, context, (found) => found.getUserNotes());

	const tool = (name: string, description: string, parameters: object, work: (store: Memory.ProjectMemoryBridge, args: Args) => Promise<string>) =>
		defineTool({
			name,
			description,
			parameters: { type: "object", ...parameters },
			execute: async (args: Args, api: Api, context: Context) => {
				const { result, reason } = await use(api, context, (found) => work(found, args));
				return { output: [{ type: "text", text: `[acm] ${result ?? reason}` }] };
			},
		} as never);

	const tools = [
		tool(
			"acm_save_memory",
			"Save a note about the project for the next sessions, in pi and here. Use it when the user asks to remember something.",
			{ properties: { note: { type: "string", minLength: 1 }, files: { type: "array", items: { type: "string" } }, ttlDays: { type: "number", minimum: 0 } }, required: ["note"] },
			async (store, { note, files, ttlDays }) => {
				if (!(await store.saveUserNote(note, files, ttlDays))) throw new Error("The note is not saved: the file is locked.");
				return `Saved${ttlDays === undefined ? "" : `, for ${ttlDays} days`}: ${note.slice(0, 80)}`;
			},
		),
		tool(
			"acm_forget",
			"Delete entries of the project notes, by `ids` with `confirm`. A `query` only lists the entries that have 1 of its words, with their ids.",
			{ properties: { query: { type: "string" }, ids: { type: "array", items: { type: "string" } }, confirm: { type: "boolean" } } },
			async (store, { query, ids, confirm }) => {
				if (!query && !ids?.length) return "Give a query or ids.";
				if (confirm && ids?.length) return `Deleted: ${await store.deleteEvents(ids)} of ${ids.length}.`;
				const matches = ids?.length ? [] : await store.searchProjectMemory(query as string);
				const lines = matches.map(({ id, eventType, summary, keyTerms }) => `${id} | ${eventType} | ${(summary || keyTerms).slice(0, 80)}`);
				const found = ids?.length ? ids : lines;
				if (found.length === 0) return "No match.";
				const more = found.length > LISTED ? [`and ${found.length - LISTED} more`] : [];
				return [`Nothing is deleted. Delete with ids and confirm: true. These ${found.length} match:`, ...found.slice(0, LISTED).map((line) => `- ${line}`), ...more].join("\n");
			},
		),
		tool(
			"acm_collect_garbage",
			"Clean the project notes: sessions of deleted folders, old events, duplicates, expired notes, files that are gone. Without `apply` it only counts.",
			{ properties: { apply: { type: "boolean" }, maxAgeDays: { type: "number", minimum: 0 } } },
			async (store, { apply, maxAgeDays = 90 }) => {
				const { stale, age, dedup, expired, orphan } = await store.collectGarbage({ maxAgeDays, dryRun: !apply });
				const counts = `stale sessions ${stale}, events of more than ${maxAgeDays} days ${age}, duplicates ${dedup}, expired notes ${expired}, files that are gone ${orphan}`;
				return `${apply ? "Deleted:" : "Nothing is deleted yet. With apply: true, these go:"} ${counts}.`;
			},
		),
	];

	/** Writes the notes of now as an entry, so that a later note does not change the requests of this conversation. After an error there is none: the next request tries again. */
	async function freeze(api: Api, context: Context) {
		try {
			const { result: text = "" } = await use(api, context, async (found) => {
				const count = (await found.getUserNotes()).length;
				const shown = (await found.getSessionBriefing()).userNotes?.length;
				const text = await found.formatSessionBriefing();
				// The library gives no note after some read errors.
				if (count && !(shown && text)) throw new Error("the project notes are not readable");
				return count > (shown ?? 0) ? `${text}\n  The newest ${shown} of ${count} notes, at the session start. acm_recall searches all notes.` : text;
			});
			await (await harness.value?.durable.conversation(api.conversationId, context))?.submit({ type: "write", entry: { kind: `${KIND}briefing`, data: { text } } }, context);
		} catch (error) {
			tell("acm", error);
		}
	}
	return { tools, freeze, all, folder };
}
