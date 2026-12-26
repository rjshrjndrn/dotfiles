// What pi's screen may do here. Each member, command and key that it uses has a rule; a test reads pi's code and fails
// on a name without one. "roam": its value or its work is on Roam. "read": it acts on this terminal only. Else: refused.
import { fileURLToPath } from "node:url";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { matchesKey, renderFakeCursor, visibleWidth } from "@earendil-works/pi-tui";
import { createRequire } from "node:module";
import { stripVTControlCharacters } from "node:util";

// `require`: see mirror.mjs.
const { withGhost } = createRequire(import.meta.url)("../../../pi/.pi/agent/omp-lib/prediction-ghost.ts");

const nothing = () => undefined;
const later = async () => undefined;
const cancelled = async () => ({ cancelled: true });
const refuse = (label, answer = nothing) => ({ text: `Not in pi-roam yet: ${label}`, answer });
const rules = (rule, names) => Object.fromEntries(names.map((name) => [name, rule]));
const refused = (names) => Object.fromEntries(names.map((name) => [name, refuse(name)]));

export const SESSION = {
	...rules("roam", ["abort", "abortBash", "clearQueue", "executeBash", "followUp", "navigateTree", "prompt", "steer"]),
	...rules("read", ["abortBranchSummary", "abortCompaction", "abortRetry", "bindExtensions"]),
	...rules("read", ["getAvailableThinkingLevels", "getContextUsage", "getFollowUpMessages", "getLastAssistantText"]),
	...rules("read", ["getSessionStats", "getSteeringMessages", "getToolDefinition", "getUserMessagesForForking"]),
	...rules("read", ["subscribe", "waitForIdle"]),
	compact: refuse("compaction by an extension", later),
	cycleModel: refuse("model change", later),
	cycleThinkingLevel: refuse("thinking level"),
	exportToHtml: refuse("/export", later),
	exportToJsonl: refuse("/export"),
	recordBashResult: refuse("!command by an extension"),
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
export const NO_PART = `Start pi-roam-tui with --extension ${fileURLToPath(new URL("../../ext/terminal/shell.ts", import.meta.url))} for !command.`;
export const CHANGES = "The session changes now.";
export const UNSEEN = "Not run: the start of this command was not on the screen. Press Up until you see its !, then Enter.";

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
const isBang = (text) => text.trim().startsWith("!");
const isCommand = (text) => isBang(text) || Object.hasOwn(COMMANDS, firstWord(text));

/** The refusal for a typed text; undefined if pi may have it. */
export function refusedInput(text) {
	return COMMANDS[firstWord(text)]?.text;
}

/**
 * pi's editor with the refused commands and keys stopped before pi sees them. The members alone are not enough: pi
 * shows "Session name set" after a refused `setSessionName`. `back`: texts that go before the draft. `held`: how many
 * texts in the editor Roam did not confirm. `shut()`: why nothing can go to Roam now. `typed`: takes each text that goes to pi. `does`: the actions of actions.mjs. `bang`: why a `!command` cannot run. `next()`: see agent.mjs.
 */
export class RoamEditor extends CustomEditor {
	#back;
	#held;
	#paste;
	/** The first row with text, if the last draw showed it. */
	#seen;
	/** `paste(path, draft)`: see images.mjs. */
	constructor(tui, theme, keybindings, { notice, back, held, shut, typed, does, paste, bang, next = nothing }) {
		super(tui, theme, keybindings);
		this.#paste = paste;
		withGhost(this, () => (back.length > 0 ? undefined : next()), { matchesKey, renderFakeCursor, visibleWidth, dim: (text) => `\x1b[2m${text}\x1b[22m` });
		this.#back = back;
		this.#held = held;
		const starts = (text) => this.#seen !== undefined && text.trim().startsWith(this.#seen);
		// A small window can cut the editor itself. The 2 names are of pi's 2 screens.
		const isCut = () => tui.terminal.rows < 20 && !(tui.getScreenLines?.() ?? tui.previousLines.slice(-tui.terminal.rows)).some((row) => starts(stripVTControlCharacters(row)));
		// Before pi takes the text: a text that stays keeps its cursor and its undo.
		const unseen = () => isBang(this.getText()) && (!starts(this.getText()) || isCut()) && (notice(UNSEEN), true);
		this.submitValue = () => unseen() || super.submitValue();
		let submit;
		const onSubmit = (text) => {
			if (isBang(text)) {
				const reason = shut() ?? bang(text);
				if (!reason) return submit(text);
				this.setText(text);
				return notice(shut() ?? `Not run: ${reason}`);
			}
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
				if (unseen()) return;
				this.setText("");
				onSubmit(text);
			};
			const read = key === "app.message.followUp" ? queue : handler;
			set(key, { read, roam: does[key] }[KEYS[key]] ?? refusal);
		};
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
	/** For Enter, Alt+Enter and Ctrl+G. A large paste shows as `[paste #1 +14 lines]`: its `!` is not on the screen, so it is no command. */
	expandPasteMarkers(text) {
		const all = super.expandPasteMarkers(text);
		return isBang(all) && !isBang(text) ? `message: ${all}` : all;
	}
	/** Not sooner: at the end of an external editor, pi sets its text in place of all that is here. */
	render(width) {
		if (this.#back.length > 0) {
			const text = [...this.#back.splice(0), this.getExpandedText()].filter(Boolean).join("\n\n");
			this.setText(isBang(text) ? `message: ${text}` : text); // Enter runs only what the person typed as a command
		}
		const empty = () => this.#back.length === 0 && this.getText() === "";
		// The user deleted the text. Not at once: Enter also empties the editor, a moment before the session gets the text.
		if (this.#held.count > 0 && empty()) setImmediate(() => empty() && this.#held.set(0));
		const drawn = super.render(width);
		const { rows } = this.getVisualLayout(this.lastWidth);
		const first = rows.findIndex((row) => row.text.trim());
		this.#seen = first >= this.scrollOffset && first < this.scrollOffset + this.renderedVisibleLineCount ? rows[first].text.trim() : undefined;
		return drawn;
	}
}
