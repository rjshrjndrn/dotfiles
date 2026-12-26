// pi's real services, session and runtime around the Roam engine. Nothing of the user's pi folder is read.
import * as pi from "@earendil-works/pi-coding-agent";
import { actions } from "./actions.mjs";
import { joinRoam, noModel, RoamAgent, textOf } from "./agent.mjs";
import { Branches } from "./branches.mjs";
import { inTime } from "./connection.mjs";
import { apply, CHANGES, EXTENSION, NO_LINK, NO_PART, RoamEditor, RUNTIME, SESSION_MANAGER, STATICS } from "./deny.mjs";
import { Images } from "./images.mjs";
import { Labels, roamNames } from "./mentions.mjs";
import { clean, historyEnd, messagesOf, short } from "./mirror.mjs";
import { queued } from "./pump.mjs";
import { BranchSummary } from "./summary.mjs";
import { TakeBack } from "./take-back.mjs";

/** For pi's model check, and for the footer until Roam gives its model. The address is a closed port. */
const MODEL = {
	...{ id: "no-model", name: "No model", reasoning: false, input: ["text"] },
	...{ cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 0, maxTokens: 8192 },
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
		const first = new Promise((resolve, reject) => branch.onView(resolve).catch(reject));
		const view = await inTime(first, link.limit);
		const older = view.before ? await branch.history(undefined, view.before) : [];
		const queue = queued(view).map(({ entry, content }) => {
			return textOf(messagesOf({ ...entry, model: [{ role: "user", content }] }));
		});
		return { link, key, entries: [...older, ...view.entries], queue };
	};
	const lost = link.closed.then(() => {
		throw new Error("The connection to Roam is lost.");
	});
	return Promise.race([all(), lost]); // after a loss, a call can wait 60 s
}

/** `extensions`: files of extensions of pi. `hideThinkingBlock`: see pi-dir.mjs. */
export async function createTerminal({ link, cwd, agentDir, extensionFactories = [], extensions = [], hideThinkingBlock }) {
	let ui;
	/** Notices for the screen of the next attach: it clears the old one. */
	const late = [];
	const later = (text) => late.push(text);
	/** "cut" after a loss, "attach" while the new screen comes, then "". Until then, a refusal must come again, 1 time. */
	let away = "";
	const notice = (text) => {
		const then = [NO_LINK, CHANGES].includes(text) ? "There was no connection to Roam: the last Enter or key did nothing." : text;
		if (away && !late.includes(then)) later(then);
		if (away !== "attach") ui?.notify(clean(text), "warning");
	};
	const told = new Set();
	/** For what an extension does again and again. */
	const once = (text) => {
		if (!told.has(text)) notice(text);
		told.add(text);
	};
	const unanswered = new Map();
	const back = [];
	/** The unconfirmed texts in the editor. An Enter that the user typed for a menu or a draft must not send them. */
	const held = {
		...{ count: 0, armed: false, round: 0 },
		/** `round`: a new one starts when these texts are sent or deleted. */
		set: (count) => Object.assign(held, { count, armed: count > 0, round: held.round + (count === 0) }),
	};
	/** `changing`: from the Enter of a command for another session until its end. No text goes to Roam then: `returned` counts them. */
	const gate = { changing: false, returned: 0 };
	/** The session of each Enter that pi has: pi can give it to the next session. */
	const enters = [];
	const labels = new Labels();
	const typed = (text) => {
		const { session } = now.link;
		enters.push({ text, session, meant: !gate.changing, mentions: labels.take(text) });
	};
	/** `meant`: the text is for this session. `mentions`: its names, also if it is not, but never those of another session. */
	const enterFor = (session) => (text) => {
		const at = enters.findIndex((enter) => enter.text === text);
		if (at < 0) return { meant: true, mentions: labels.take(text) }; // Alt+Enter in a run
		const [enter] = enters.splice(at, 1);
		return { meant: enter.meant && enter.session === session, mentions: enter.session === now.link.session ? enter.mentions : [] };
	};
	/** `session`: that of the names. Another one has other files. */
	const giveBack = (session) => (text, { why, mentions = [], mayBeSent = false }) => {
		back.push(session === now.link.session ? labels.join(text, mentions) : text);
		gate.returned++; // only a change reads it, and it starts at 0
		if (mayBeSent) held.set(held.count + 1);
		if (why) notice(why);
	};
	const tell = (text) => (agent.connected ? notice : later)(text);
	const copies = new TakeBack({
		...{ tell, history: () => now.entries },
		giveBack(list, why, mayBeSent) {
			for (const copy of list) giveBack(now.link.session)(clean(copy.text), { mentions: copy.mentions, mayBeSent });
			for (const copy of list) copy.round = held.round;
			tell(why);
		},
		sure: ({ round }) => round === held.round && held.set(held.count - 1),
	});
	/** The first Enter only gives the text back; the next one sends it. */
	const holdsBack = (text, mentions) => {
		const why = "Not sent: first answer the question about the branch that you left.";
		if (summary.asked && summary.asked !== agent) return giveBack(now.link.session)(text, { why, mentions }) ?? true;
		if (!held.armed) {
			held.set(0); // it goes to Roam now
			return false;
		}
		held.armed = false;
		const what = `Not sent: Roam did not confirm ${held.count} messages in this text.`;
		giveBack(now.link.session)(text, { why: `${what} Look in the session, then press Enter again to send it.`, mentions });
		return true;
	};
	/** Only pi-roam sets the editor: its guards are there. */
	const keepEditor = (session) => {
		const bind = session.bindExtensions.bind(session);
		session.bindExtensions = ({ uiContext, ...bindings }) => {
			ui = uiContext; // before the first handler of an extension
			const kept = () => once("pi-roam keeps its editor. An extension shows less.");
			// pi copies only own members, and some are getters.
			const members = { ...Object.getOwnPropertyDescriptors(uiContext), setEditorComponent: { value: kept, enumerable: true } };
			return bind({ ...bindings, uiContext: Object.defineProperties({}, members) });
		};
	};
	/** The items for a text after "@": only for the screen, the connection and the text of the question. */
	const ask = async (query, signal) => {
		const asked = agent;
		if (asked.shut) return [];
		const { link } = now;
		const aborted = new Promise((resolve) => signal.addEventListener("abort", () => resolve([]), { once: true }));
		const failed = (error) => {
			if (!signal.aborted && !asked.shut) once(`Roam does not show its files: ${error.message}`);
			return [];
		};
		const found = await Promise.race([aborted, asked.inTime(link.names(query)).catch(failed)]);
		if (link.skills() === false) once("This Roam server does not show its skills to pi-roam.");
		return found.map((item) => ({ ...item, value: `@${item.label}`, asked }));
	};
	const take = ({ asked, mention }) => {
		if (asked !== agent || agent.shut) return false;
		labels.add(mention);
		return true;
	};
	const images = new Images({
		...{ labels, notice, tell, shut: () => agent.shut },
		async send(name, bytes, label, signal) {
			const asked = agent;
			const file = await asked.inTime(now.link.newFile(name));
			await asked.inTime(file.put(bytes, signal));
			return file.mention(label);
		},
	});
	const summary = new BranchSummary({ ui: () => ui, notice });
	const paste = (path, draft) => images.paste(path, draft);
	let runner;
	/** Why the `!command` in `text` cannot run. It never goes to the model as a message. */
	const bang = (text) => {
		if (!text.trim().replace(/^!!?/, "").trim()) return "type a command after !.";
		if (images.has(text) || labels.of(text).length > 0) return "a command cannot have an image or a name from the list after @.";
		if (!runner.hasHandlers("user_bash")) return NO_PART;
		if (!held.armed) return;
		held.armed = false; // as in holdsBack
		return "Roam did not confirm a message in this text. Look in the session, then press Enter again to run it.";
	};
	let editor;
	const onStart = ({ reason }, ctx) => {
		ui.addAutocompleteProvider((own) => roamNames(own, { ask, take }));
		ui.setEditorComponent((tui, theme, keybindings) => {
			editor = new RoamEditor(tui, theme, keybindings, { notice, back, held, shut: () => agent.shut, typed, does, paste, bang, next: () => agent.next });
			// pi itself fills the history of Up only at its start.
			if (reason === "new")
				for (const { message } of ctx.sessionManager.buildContextEntries())
					if (message?.role === "user") editor.addToHistory(textOf(message));
			return editor;
		});
	};
	const roam = (api) => {
		api.registerProvider("roam", { ...PROVIDER, streamSimple: noModel });
		api.on("session_start", onStart);
		api.events.on("pi-roam:hold", (give) => give(now.link.hold)); // all that a terminal part gets
		api.registerMessageRenderer("branch", ({ content }, { expanded }) => {
			const row = new pi.BranchSummaryMessageComponent({ summary: content });
			row.setExpanded(expanded);
			return row;
		});
	};

	let now = await read(link);
	const nothing = () => ({ runs: new Map(), entries: new Set(), tree: false });
	let known = nothing();
	let request = Promise.withResolvers();
	/** Asks the loop of connection.mjs for another session. Ends when its screen is there; an error if it does not come. */
	const go = (session) =>
		new Promise((resolve, reject) => {
			const ending = (settle) => (value) => {
				request = Promise.withResolvers();
				settle(value);
			};
			notice(CHANGES);
			request.resolve({ session, done: ending(resolve), failed: ending(reject) });
		});
	const unconfirmed = () => {
		if (summary.asked) return "First answer the question about the branch that you left.";
		if (copies.size > 0) return `Roam did not answer Alt+Up for ${copies.size} messages. Wait, or press it again.`;
		const count = held.count + unanswered.size;
		return count > 0 && `Roam did not confirm ${count} messages. Send or delete them first.`;
	};
	const { promise: moved, resolve: move } = Promise.withResolvers();
	let agent;
	let does;
	let calls = 0;
	const blocked = () => {
		calls++;
		return noModel();
	};
	/** pi calls it for its first session, and for the new one after a loss or a change of the session. */
	const create = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
		const { link, key, entries } = now;
		const branches = new Branches(sessionManager);
		branches.add(key, entries.slice(0, historyEnd(entries)));
		branches.show(key);
		apply(sessionManager, SESSION_MANAGER, notice);
		apply(sessionManager, EXTENSION.sessionManager, once);
		sessionManager.getSessionName = () => link.name() || undefined;
		const settingsManager = pi.SettingsManager.inMemory({
			...{ compaction: { enabled: false }, retry: { enabled: false } },
			...{ branchSummary: { skipPrompt: true }, quietStartup: true, hideThinkingBlock },
		});
		const services = await pi.createAgentSessionServices({
			...{ cwd, agentDir, settingsManager },
			resourceLoaderOptions: {
				...{ noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true },
				extensionFactories: [roam, ...extensionFactories],
				additionalExtensionPaths: extensions,
			},
		});
		const { modelRuntime, resourceLoader } = services;
		const { errors } = resourceLoader.getExtensions();
		// Later, pi shows them on its screen.
		if (!agent && errors.length > 0) throw new Error(errors.map(({ path, error }) => `${path}: ${error}`).join("\n"));
		for (const name of MODEL_CALLS) modelRuntime[name] = name.startsWith("stream") ? blocked : async () => blocked();
		modelRuntime.getAvailableSnapshot = () => []; // pi offers them after "/model "
		const [model] = modelRuntime.getAllModels("roam");
		const user = { notice, later, unanswered, giveBack: giveBack(link.session), known, moved: move, gate, copies };
		agent = new RoamAgent({ link, key, branches, model, sessionManager, ...user });
		agent.streamFunction = blocked;
		const before = (id) => ({ ...branches.target(id), text: textOf(sessionManager.getEntry(id).message) });
		does = actions({ link, agent, notice, ui: () => ui, later, unconfirmed, go, before, gate, back, summary });
		const session = new pi.AgentSession({
			...{ agent, sessionManager, settingsManager, cwd, resourceLoader, modelRuntime, sessionStartEvent },
			...{ initialActiveToolNames: [], allowedToolNames: [], extensionRunnerRef: {} },
		});
		runner = session.extensionRunner;
		joinRoam({ session, agent, link, summary, notice, once, holdsBack, images, enterOf: enterFor(link.session), giveBack: user.giveBack });
		keepEditor(session);
		return { session, services, extensionsResult: resourceLoader.getExtensions(), diagnostics: services.diagnostics };
	};
	const sessionManager = pi.SessionManager.inMemory(cwd);
	const runtime = await pi.createAgentSessionRuntime(create, { cwd, agentDir, sessionManager });
	const newSession = runtime.newSession.bind(runtime);
	apply(runtime, RUNTIME, notice);
	runtime.fork = (id, options) => does.fork(id, options);
	const dispose = runtime.dispose.bind(runtime);
	// pi stops the run first, but here the run belongs to the session and other people watch it.
	runtime.dispose = () => {
		agent.end();
		return dispose();
	};
	apply(pi.SessionManager, STATICS, notice);

	/** Follows Roam. Only after pi drew the history, or the first changes show 2 times. */
	const start = async () => {
		const [{ link, key, queue }, mine] = [now, agent];
		summary.show({ link, agent });
		const texts = queue.map((text) => `"${short(text)}"`).join(", ");
		if (texts) notice(`Roam has ${queue.length} messages in its queue: ${texts}. Do not send them again.`);
		const failed = (error) => mine.over || notice(`Roam does not send a branch: ${error.message}`);
		try {
			await mine.follow(key);
		} catch {
			return link.close(); // a screen that does not follow is as a loss
		}
		link.onModels(() => mine.showModel());
		link.onName(() => mine.showName());
		mine.showName();
		link.onMain(() => mine.checkMain());
		mine.checkMain();
		link.tree?.onBranches((list) => {
			if (list.length === 0) return; // the plugin starts, and did not read the session yet
			for (const { conversation, parent } of list) mine.follow(conversation, parent?.at).catch(failed);
			mine.hasTree = true;
		});
	};
	return {
		...{ runtime, start, read },
		/** The refused model calls of all sessions. */
		blockedCalls: () => calls,
		/** The texts that Roam did not confirm and the editor did not show. */
		unsent: () => [...[...unanswered.values()].map(({ text }) => text), ...copies.texts(), ...back].filter(Boolean),
		draft: () => ui.getEditorText(),
		/** Resolves with the reason when the session is on another branch than the screen. */
		moved,
		/** The id of the session on the screen. */
		at: () => now.link.session,
		wanted: () => request.promise,
		/** The screen of another session, from what `read` gave. Only the editor text stays. */
		async change(screen) {
			agent.end();
			now = screen;
			known = nothing(); // each session counts its entries from the start
			const names = labels.of([...back, ui.getEditorText()].join("\n")).length;
			labels.clear();
			images.drop();
			await newSession();
			if (names > 0) notice("The names after @ in the editor are plain words now: they are of the other session.");
			if (summary.open) notice("The summary of the branch goes on in the old session.");
			late.length = 0; // a call to the old session goes on there
			// The new session cleared the notice of each text.
			if (gate.returned > 0)
				notice(`${gate.returned} messages are in the editor again: they did not go to Roam. Enter sends them to this session.`);
			void start();
		},
		lose() {
			agent.end();
			editor?.closeList();
			notice("The connection to Roam is lost. Trying again.");
			away = "cut";
		},
		/** The new screen after a loss, from what `read` gave. Only the editor text stays. */
		async show(screen) {
			now = screen;
			const lost = [...unanswered.values()];
			// Before the new session: from then on, an Enter goes to the new link.
			unanswered.clear();
			back.push(...lost.map(({ text }) => text));
			for (const { mentions } of lost) labels.add(...mentions);
			held.set(held.count + lost.length);
			away = "attach";
			await newSession();
			away = "";
			notice("Connected again.");
			for (const text of late.splice(0)) notice(text);
			const look = "They can still come. Look in the session before you send them again.";
			if (held.count > 0) notice(`Roam did not confirm ${held.count} messages. ${look}`);
			void start();
		},
	};
}
