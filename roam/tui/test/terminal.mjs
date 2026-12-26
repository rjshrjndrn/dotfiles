// A terminal without a screen: the real AgentSession and runtime, with a UI that notes what it must show.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CustomEditor, initTheme } from "@earendil-works/pi-coding-agent";
import { CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
import { createTerminal } from "../src/runtime.mjs";

export async function until(what, check, ms = 15_000) {
	const end = Date.now() + ms;
	for (;;) {
		const value = await check();
		if (value) return value;
		if (Date.now() > end) throw new Error(`timeout: ${what}`);
		await new Promise((r) => setTimeout(r, 20));
	}
}

/** For the stand-in of a link or a branch: no models and no name. */
export const BARE = { models: () => [], onModels() {}, onModel: async () => {}, name: () => "", onName() {} };

/** What an editor of pi needs of its screen. */
export const SCREEN = [
	{ requestRender() {}, terminal: { rows: 50 } },
	{ borderColor: (text) => text, selectList: { selectedText: (text) => text, description: (text) => text, scrollInfo: (text) => text, noMatch: (text) => text } },
	{ matches: () => false },
];

/** `extensions`: files, as `--extension` gives them. `own`: what `takeFrom` gives. */
export async function openTerminal(link, extensionFactories = [], extensions = [], own = {}) {
	initTheme("dark");
	const dir = mkdtempSync(join(tmpdir(), "pi-roam-test-"));
	const notices = [];
	const events = [];
	const terminal = await createTerminal({ link, cwd: dir, agentDir: join(dir, "agent"), extensionFactories, extensions, ...own });
	let editor = new CustomEditor(...SCREEN);
	let names;
	const type = (text) => editor.setText(text);
	/** Each list and text box that the screen opened. The user: `choose` gets the rows and gives 1 of them, `write` gets the box and gives a text; undefined is Esc. */
	const lists = [];
	const user = { choose: () => undefined, write: () => undefined };
	/** The footer of an extension, on a machine whose folder has a git branch. */
	let footer;
	const footerData = { getGitBranch: () => "local-branch", onBranchChange: () => () => {}, getAvailableProviderCount: () => 1, getExtensionStatuses: () => new Map() };
	const uiContext = {
		...{ notify: (text) => notices.push(text), setStatus() {}, getEditorText: () => editor.getExpandedText() },
		select: async (title, options) => {
			lists.push({ title, options });
			return user.choose(options);
		},
		// A real text box of pi. An answer goes after the text that is in it already.
		custom: (factory, { blocked }) =>
			new Promise((resolve) => {
				const box = factory(SCREEN[0], undefined, SCREEN[2], resolve);
				lists.push({ title: blocked.message });
				void Promise.resolve(user.write(box)).then((text) => {
					if (text) box.handleInput(text);
					box.handleInput(text === undefined ? "\x1b" : "\r");
				});
			}),
		// As pi: its own source has the commands and the files of this machine.
		addAutocompleteProvider: (factory) => (names = factory(new CombinedAutocompleteProvider([{ name: "model" }], dir))),
		setFooter: (factory) => (footer = factory(SCREEN[0], { fg: (_color, text) => text }, footerData)),
		setEditorComponent(factory) {
			const draft = editor.getExpandedText();
			editor = factory(...SCREEN);
			editor.setAutocompleteProvider(names);
			type(draft);
		},
	};
	const { runtime } = terminal;
	// pi does the same for its first session and for each new one.
	const bind = () => {
		runtime.session.subscribe((event) => void events.push(event));
		return runtime.session.bindExtensions({ uiContext, mode: "tui", onError: (e) => notices.push(`extension: ${e.error}`) });
	};
	runtime.setRebindSession(bind);
	await bind();
	await terminal.start();
	/** The text in the editor after the screen drew it. */
	const typed = () => {
		editor.render(80);
		return editor.getExpandedText();
	};
	const close = async () => {
		await runtime.dispose();
		rmSync(dir, { recursive: true, force: true });
	};
	return {
		...{ ...terminal, notices, events, lists, user, dir, type, typed, close },
		get editor() {
			return editor;
		},
		get footer() {
			return footer?.render(200).join("\n");
		},
		get session() {
			return runtime.session;
		},
		get agent() {
			return runtime.session.agent;
		},
		get sessionManager() {
			return runtime.session.sessionManager;
		},
	};
}

/** A select in /tree: the calls of pi's showTreeSelector, in its order. */
export async function select(session, id) {
	assert.equal(session.settingsManager.getBranchSummarySkipPrompt(), true);
	if (session.isStreaming) {
		session.clearQueue();
		await session.abort();
	}
	return session.navigateTree(id, { summarize: false, customInstructions: undefined });
}

/** A select in /fork, or /clone without an id: the calls of pi's showUserMessageSelector and handleCloneCommand. */
export async function fork(s, id) {
	const result = id ? await s.runtime.fork(id) : await s.runtime.fork(s.sessionManager.getLeafId(), { position: "at" });
	if (!result.cancelled) s.type((id && result.selectedText) || ""); // /clone empties the editor
	return result;
}

/** The words of the user messages in pi's copy, or in Roam's entries. */
export const said = (messages) =>
	messages.filter((m) => m.role === "user").map((m) => m.content.map((c) => c.text).join(""));
