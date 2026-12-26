// What pi's screen may do here. Each member, command and key that it uses has a rule; a test reads pi's code and fails
// on a name without one. "roam": its value or its work is on Roam. "read": it acts on this terminal only. Else: refused.
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { matchesKey, renderFakeCursor, visibleWidth } from "@earendil-works/pi-tui";
import { createRequire } from "node:module";

// `require`: see mirror.mjs.
const { withGhost } = createRequire(import.meta.url)("../../../pi/.pi/agent/omp-lib/prediction-ghost.ts");

const nothing = () => undefined;
const later = async () => undefined;
const cancelled = async () => ({ cancelled: true });
const refuse = (label, answer = nothing) => ({ text: `Not in pi-roam yet: ${label}`, answer });
const rules = (rule, names) => Object.fromEntries(names.map((name) => [name, rule]));
const refused = (names) => Object.fromEntries(names.map((name) => [name, refuse(name)]));

export const SESSION = {
	...rules("roam", ["abort", "clearQueue", "followUp", "navigateTree", "prompt", "steer"]),
	...rules("read", ["abortBash", "abortBranchSummary", "abortCompaction", "abortRetry", "bindExtensions"]),
	...rules("read", ["getAvailableThinkingLevels", "getContextUsage", "getFollowUpMessages", "getLastAssistantText"]),
	...rules("read", ["getSessionStats", "getSteeringMessages", "getToolDefinition", "getUserMessagesForForking"]),
	...rules("read", ["subscribe", "waitForIdle"]),
	compact: refuse("compaction by an extension", later),
	cycleModel: refuse("model change", later),
	cycleThinkingLevel: refuse("thinking level"),
	executeBash: refuse("!command", async () => ({ output: "", exitCode: undefined, cancelled: true, truncated: false })),
	exportToHtml: refuse("/export", later),
	exportToJsonl: refuse("/export"),
	recordBashResult: refuse("!command"),
	reload: refuse("/reload", later),
	setAutoCompactionEnabled: refuse("auto-compaction"),
	setCacheWarmingMode: refuse("cache warming"),
	setFollowUpMode: refuse("follow-up mode"),
	setModel: refuse("model change", later),
	setScopedModels: refuse("/scoped-models"),
	setSessionName: refuse("session name from an extension"),
	setSteeringMode: refuse("steering mode"),
	setThinkingLevel: refuse("thinking level"),
};
export const RUNTIME = {
	...rules("read", ["dispose", "setBeforeSessionInvalidate", "setRebindSession", "takeUnreportedDiagnostics"]),
	fork: "roam",
	importFromJsonl: refuse("/import", cancelled),
	newSession: refuse("/new", cancelled),
	switchSession: refuse("/resume", cancelled),
};
/** Static members: without a rule, /resume would list and change the session files of this machine. */
export const STATICS = {
	forkFrom: refuse("/fork", () => ({ getSessionFile: nothing })),
	list: refuse("/resume", async () => []),
	listAll: refuse("/resume", async () => []),
	open: refuse("session rename", () => ({ appendSessionInfo: nothing })),
};
export const SESSION_MANAGER = {
	...rules("read", ["buildContextEntries", "getBranch", "getCustomSessionDir", "getCwd", "getEntries", "getEntry"]),
	...rules("read", ["getLeafId", "getSessionDir", "getSessionFile", "getSessionId", "getTree"]),
	...rules("read", ["isPersisted"]),
	getSessionName: "roam",
	appendLabelChange: refuse("labels"),
};
/** What only an extension calls. Its words would show here as a part of the session, but Roam does not have them. */
export const EXTENSION = {
	session: { sendCustomMessage: refuse("message of an extension", later) },
	sessionManager: {
		appendCustomEntry: refuse("entry of an extension"),
		appendUsage: refuse("usage of an extension", () => ({})), // pi reads the answer
	},
	image: refuse("image of an extension").text,
};
export const COMMANDS = {
	...rules("read", ["/arminsayshi", "/changelog", "/clone", "/copy", "/debug", "/dementedelves", "/fork"]),
	...rules("read", ["/hotkeys", "/quit", "/session", "/tree"]),
	...rules("roam", ["/compact", "/model", "/name", "/new", "/resume", "/thinking"]),
	...refused(["/bug", "/export", "/import", "/login", "/logout", "/radius"]),
	...refused(["/reload", "/scoped-models", "/settings", "/share", "/trust"]),
};
export const KEYS = {
	...rules("read", ["app.clear", "app.editor.external", "app.message.copy", "app.message.followUp", "app.session.tree"]),
	...rules("read", ["app.session.fork", "app.suspend", "app.thinking.toggle", "app.tools.expand"]),
	...rules("roam", ["app.message.dequeue", "app.model.select", "app.session.new", "app.session.resume", "app.thinking.cycle"]),
	"app.model.cycleBackward": refuse("model change"),
	"app.model.cycleForward": refuse("model change"),
};

export const NO_LINK = "No connection to Roam.";
export const CHANGES = "The session changes now.";

/** Puts the refusals of `table` in place of the members of `target`. */
export function apply(target, table, notice) {
	for (const [name, rule] of Object.entries(table))
		if (typeof rule === "object")
			target[name] = () => {
				notice(rule.text);
				return rule.answer();
			};
}

const firstWord = (text) => text.trim().split(/\s/)[0];
const isCommand = (text) => text.trim().startsWith("!") || Object.hasOwn(COMMANDS, firstWord(text));

/** The refusal for a typed text; undefined if pi may have it. */
export function refusedInput(text) {
	if (!isCommand(text)) return;
	return text.trim().startsWith("!") ? SESSION.executeBash.text : COMMANDS[firstWord(text)].text;
}

/**
 * pi's editor with the refused commands and keys stopped before pi sees them. The members alone are not enough: pi
 * shows "Session name set" after a refused `setSessionName`. `back`: texts that go before the draft. `held`: how many
 * texts in the editor Roam did not confirm. `shut()`: why nothing can go to Roam now. `typed`: takes each text that goes to pi. `does`: the actions of actions.mjs. `next()`: see agent.mjs.
 */
export class RoamEditor extends CustomEditor {
	#back;
	#held;
	#paste;
	#next;
	/** The answer whose grey text ended. */
	#passed;
	/** `paste(path, draft)`: see images.mjs. */
	constructor(tui, theme, keybindings, { notice, back, held, shut, typed, does, paste, next = nothing }) {
		super(tui, theme, keybindings);
		this.#paste = paste;
		this.#next = next;
		withGhost(this, () => this.#ghost(), { matchesKey, renderFakeCursor, visibleWidth, dim: (text) => `\x1b[2m${text}\x1b[22m` });
		this.#back = back;
		this.#held = held;
		let submit;
		const onSubmit = (text) => {
			const why = refusedInput(text);
			if (why) return notice(why);
			const [, word, words] = text.trim().match(/^(\S*)\s*(.*)$/s);
			if (COMMANDS[word] === "roam") {
				if (words && shut()) back.push(text);
				return does[word](words);
			}
			if (COMMANDS[word] !== "read" || !words) {
				if (word && !COMMANDS[word]) typed(text.trim());
				return submit(text);
			}
			back.push(text); // pi sends such a text to the model
			notice(`${word} takes no words.`);
		};
		Object.defineProperty(this, "onSubmit", {
			get: () => submit && onSubmit,
			set: (handler) => (submit = handler),
		});
		let escape;
		const onEscape = () => {
			if (shut() === NO_LINK) notice(NO_LINK);
			else if (does["app.interrupt"]()) return;
			escape();
		};
		Object.defineProperty(this, "onEscape", { get: () => escape && onEscape, set: (handler) => (escape = handler) });
		const set = this.actionHandlers.set.bind(this.actionHandlers);
		this.actionHandlers.set = (key, handler) => {
			const refusal = () => notice((KEYS[key] ?? refuse(key)).text);
			// In a run, pi sends each text of Alt+Enter as a prompt, also a command.
			const queue = () => {
				const text = this.getExpandedText();
				if (!isCommand(text)) return handler();
				this.setText("");
				onSubmit(text);
			};
			const read = key === "app.message.followUp" ? queue : handler;
			set(key, { read, roam: does[key] }[KEYS[key]] ?? refusal);
		};
	}
	/** The grey text. A text in the editor ends it, also when that text goes. */
	#ghost() {
		const { id, text } = this.#next() ?? {};
		if (this.#back.length > 0 || this.getText() !== "") this.#passed = id ?? this.#passed;
		return id === this.#passed ? undefined : text;
	}
	/** Not for Tab and Right on a grey text: `withGhost` takes them. */
	handleInput(data) {
		if (this.#ghost()) this.#passed = this.#next().id;
		super.handleInput(data);
	}
	#names;
	setAutocompleteProvider(provider) {
		this.#names = provider;
		super.setAutocompleteProvider(provider);
	}
	/** pi closes the list when it gets a source. */
	closeList() {
		if (this.isShowingAutocomplete()) super.setAutocompleteProvider(this.#names);
	}
	/** pi's Ctrl+V gives a text, or the path of the file that it made for an image. */
	insertTextAtCursor(text) {
		const label = this.#paste(text, this.getExpandedText());
		const { line, col } = this.getCursor();
		const space = /\S$/.test(this.getLines()[line].slice(0, col)) ? " " : "";
		super.insertTextAtCursor(label ? `${space}@${label} ` : (label ?? text));
	}
	/** Not sooner: at the end of an external editor, pi sets its text in place of all that is here. */
	render(width) {
		if (this.#back.length > 0) this.setText([...this.#back.splice(0), this.getExpandedText()].filter(Boolean).join("\n\n"));
		const empty = () => this.#back.length === 0 && this.getText() === "";
		// The user deleted the text. Not at once: Enter also empties the editor, a moment before the session gets the text.
		if (this.#held.count > 0 && empty()) setImmediate(() => empty() && this.#held.set(0));
		return super.render(width);
	}
}
