// pi's real services, session and runtime around the Roam engine. Nothing of the user's pi folder is read.
import * as pi from "@earendil-works/pi-coding-agent";
import { joinRoam, noModel, RoamAgent, textOf } from "./agent.mjs";
import { Branches } from "./branches.mjs";
import { apply, RoamEditor, RUNTIME, SESSION_MANAGER, STATICS } from "./deny.mjs";
import { clean, historyEnd, messagesOf } from "./mirror.mjs";

/** A label for pi's footer and its model check. The address is a closed port. */
const MODEL = {
	...{ id: "roam-session-model", name: "Roam session model", reasoning: false, input: ["text"] },
	...{ cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 8192 },
};
const PROVIDER = { name: "Roam", baseUrl: "http://127.0.0.1:9/closed", apiKey: "none", api: "roam", models: [MODEL] };
const MODEL_CALLS = [
	...["stream", "streamSimple", "streamDeferred", "complete", "completeSimple", "fetchDeferred"],
	...["generateImages", "classify"],
];

/** The start of a screen: 1 branch, with its history and its queue from 1 view. A later view can have a text in neither. */
async function read(link) {
	const key = link.main();
	const branch = link.branch(key);
	const all = async () => {
		const view = await new Promise((resolve, reject) => branch.onView(resolve).catch(reject));
		const older = view.before ? await branch.history(undefined, view.before) : [];
		const queue = (view.docs["pi.inbox"]?.items ?? []).map(({ entry, content }) => {
			return textOf(messagesOf({ ...entry, model: [{ role: "user", content }] }));
		});
		return { link, key, entries: [...older, ...view.entries], queue };
	};
	const lost = link.closed.then(() => {
		throw new Error("The connection to Roam is lost.");
	});
	return Promise.race([all(), lost]); // after a loss, a call can wait 60 s
}

export async function createTerminal({ link, cwd, agentDir, extensionFactories = [] }) {
	let ui;
	const notice = (text) => ui?.notify(clean(text), "warning");
	const unanswered = new Map();
	const back = [];
	const giveBack = (text, why) => {
		back.push(text);
		notice(why);
	};
	const onStart = (_event, ctx) => {
		ui = ctx.ui;
		ui.setEditorComponent((tui, theme, keybindings) => new RoamEditor(tui, theme, keybindings, notice, back));
	};
	const roam = (api) => {
		api.registerProvider("roam", { ...PROVIDER, streamSimple: noModel });
		api.on("session_start", onStart);
	};

	const sessionManager = pi.SessionManager.inMemory(cwd);
	const branches = new Branches(sessionManager);
	const { key, entries, queue } = await read(link);
	branches.add(key, entries.slice(0, historyEnd(entries)));
	branches.show(key);

	let agent;
	let calls = 0;
	const blocked = () => {
		calls++;
		return noModel();
	};
	const create = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
		const settingsManager = pi.SettingsManager.inMemory({
			...{ compaction: { enabled: false }, retry: { enabled: false } },
			...{ branchSummary: { skipPrompt: true }, quietStartup: true },
		});
		const services = await pi.createAgentSessionServices({
			...{ cwd, agentDir, settingsManager },
			resourceLoaderOptions: {
				...{ noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true },
				extensionFactories: [roam, ...extensionFactories],
			},
		});
		const { modelRuntime, resourceLoader } = services;
		for (const name of MODEL_CALLS) modelRuntime[name] = name.startsWith("stream") ? blocked : async () => blocked();
		const [model] = modelRuntime.getAllModels("roam");
		agent = new RoamAgent({ link, key, branches, model, sessionManager, notice, unanswered, giveBack });
		agent.streamFunction = blocked;
		const session = new pi.AgentSession({
			...{ agent, sessionManager, settingsManager, cwd, resourceLoader, modelRuntime, sessionStartEvent },
			...{ initialActiveToolNames: [], allowedToolNames: [], extensionRunnerRef: {} },
		});
		joinRoam({ session, agent, link, notice });
		return { session, services, extensionsResult: resourceLoader.getExtensions(), diagnostics: services.diagnostics };
	};
	const runtime = await pi.createAgentSessionRuntime(create, { cwd, agentDir, sessionManager });
	apply(runtime, RUNTIME, notice);
	const dispose = runtime.dispose.bind(runtime);
	runtime.dispose = () => {
		agent.leaving = true;
		return dispose();
	};
	apply(sessionManager, SESSION_MANAGER, notice);
	apply(pi.SessionManager, STATICS, notice);

	return {
		...{ runtime, agent, sessionManager, services: runtime.services },
		blockedCalls: () => calls,
		/** The texts that Roam did not confirm and the editor did not show. */
		unsent: () => [...unanswered.values(), ...back],
		/** Resolves when another client moved the session to another branch. */
		moved: agent.moved,
		/** Follows Roam. Only after pi drew the history, or the first changes show 2 times. */
		async start() {
			const texts = queue.map((text) => `"${text}"`).join(", ");
			if (texts) notice(`Roam has ${queue.length} messages in its queue: ${texts}. Do not send them again.`);
			await agent.follow(key);
			link.onMain(() => agent.checkMain());
			agent.checkMain();
			link.tree?.onBranches((list) => {
				if (list.length === 0) return; // the plugin starts, and did not read the session yet
				for (const { conversation, parent } of list)
					agent.follow(conversation, parent?.at).catch((error) => notice(`Roam does not send a branch: ${error.message}`));
				agent.hasTree = true;
			});
		},
	};
}
