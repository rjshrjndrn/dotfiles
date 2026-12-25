// pi's real services, session and runtime around the Roam engine. Nothing of the user's pi folder is read.
import * as pi from "@earendil-works/pi-coding-agent";
import { joinRoam, noModel, RoamAgent } from "./agent.mjs";
import { Branches } from "./branches.mjs";
import { apply, RoamEditor, RUNTIME, SESSION_MANAGER, STATICS } from "./deny.mjs";
import { clean, historyEnd } from "./mirror.mjs";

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
	const key = link.main();
	const entries = await link.branch(key).history();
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
