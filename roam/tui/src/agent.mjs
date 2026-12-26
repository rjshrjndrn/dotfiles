// The engine below pi's real AgentSession: the public shape of pi-agent-core's Agent, but Roam does the work.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { ANSWER_MS, inTime } from "./connection.mjs";
import { apply, CHANGES, EXTENSION, NO_LINK, NO_PART, SESSION } from "./deny.mjs";
import { once, partsOf } from "./mentions.mjs";
import { clean, drawn, messagesOf, nextOf, short } from "./mirror.mjs";
import { COMPACTS, Pump } from "./pump.mjs";

export const noModel = () => {
	throw new Error("pi-roam-tui never calls a model on this machine");
};
export const textOf = (messages) =>
	[messages]
		.flat()
		.filter((m) => m.role === "user")
		.flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((c) => c.type === "text").map((c) => c.text)))
		.join("\n");

/** What pi does not tell the agent of the text that it works on: `extension`: an extension sent it; `mentions`: its names. */
const origin = new AsyncLocalStorage();

export class RoamAgent {
	steeringMode = "one-at-a-time";
	followUpMode = "one-at-a-time";
	streamFunction = noModel;
	/** The user quits, or the connection is lost. Nothing of this agent comes to the screen, and nobody waits for it. */
	over = false;
	/** AgentSession's own `clearQueue`, for the end of a run. */
	clearShownQueue = () => {};
	/** Tells the extensions that the run of any client ended. */
	settled = async () => {};
	/** The server has the tree plugin. */
	hasTree = false;
	/** Ends when the select of a branch, if there is one, is done and drawn. */
	moving = Promise.resolve();
	#listeners = new Set();
	#link;
	#notice;
	#moved;
	#unanswered;
	#giveBack;
	/** A notice that also comes after the end of this agent. */
	#tell;
	/** The same, but after the next attach: that one clears the screen. */
	#later;
	/** The last notice of a text of an extension: 1 time, because an extension can try all the time. */
	#dropped;
	/** A move of this terminal has no clear result: Roam can still do it. */
	#tried = false;
	#pump;
	#branches;
	/** The branch on the screen. It is Roam's main, or the terminal ends. */
	#key;
	/** The newest state of each branch. */
	#views = new Map();
	#returned = new Map();
	/** The model of each branch, as Roam has it. */
	#models = new Map();
	/** pi's model of the registry. It gives the members that Roam does not have. */
	#model;
	/** Ends with the last change of the model from this terminal. */
	#setting = Promise.resolve();
	/** The last notice of withdrawn texts, by branch. A new screen has none, so this is not in `known`. */
	#told = new Map();
	#known;
	#gate;
	/** The copies of Alt+Up (take-back.mjs). */
	#copies;
	/** The `!command` that runs, the end of the last one, and the ids of all: pi draws them in its own box. */
	command;
	#commandEnd = -Infinity;
	#commands = new Set();
	/** Stops and moves of this terminal that go on. */
	#open = 0;
	#queue = Promise.resolve();
	#idle = Promise.withResolvers();
	#gone = Promise.withResolvers();

	/**
	 * `unanswered`: texts without an answer from Roam, by request id. `giveBack(text, { why, mentions, mayBeSent })`: to the editor. `known`: what
	 * the user knows of the branches, also from before a loss: the last run, the entries, if the screen showed a run. `moved()`:
	 * another client moved the session to another branch. `gate.changing`: a change of the session goes on.
	 */
	constructor({ link, key, branches, model, sessionManager, notice, later, unanswered, giveBack, known, moved, gate, copies }) {
		this.#link = link;
		this.#tell = notice;
		this.#later = later;
		this.#notice = (text) => this.over || notice(text);
		this.#known = known;
		this.#moved = moved;
		this.#gate = gate;
		this.#copies = copies;
		this.#unanswered = unanswered;
		this.#giveBack = giveBack;
		this.#key = key;
		this.#model = model;
		this.#branches = branches;
		this.#pump = new Pump(branches.ids());
		this.#idle.resolve();
		this.sessionId = sessionManager.getSessionId();
		this.state = {
			...{ systemPrompt: "", model: { ...model, id: "…" }, thinkingLevel: "off", tools: [], isStreaming: false },
			...{ messages: sessionManager.buildSessionContext().messages, streamingMessage: undefined },
			...{ pendingToolCalls: new Set(), errorMessage: undefined },
		};
	}

	subscribe(listener) {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}
	async prompt(messages) {
		const { shut } = this;
		const sent = this.#send(textOf(messages), "followUp");
		if (!shut) this.#show(() => this.#pump.start());
		await this.orOver(sent);
		await this.waitForIdle();
	}
	steer(message) {
		void this.#send(textOf(message), "steer");
	}
	followUp(message) {
		void this.#send(textOf(message), "followUp");
	}
	/** After the events that wait now, the run on the screen is over or was never there. */
	waitForIdle() {
		return this.orOver(this.#queue.then(() => this.#idle.promise));
	}
	/** The result of `work`; undefined when this agent ends first. A call to Roam can wait 60 s after a loss. */
	orOver = (work) => Promise.race([work, this.#gone.promise]);
	/** The same for a command: it fails when this agent ends first. */
	orFail = (work) => Promise.race([work, this.#gone.promise.then(() => Promise.reject(new Error(NO_LINK)))]);
	/** The same with a limit, for each call of a change of the session: no text goes to Roam until it ends. */
	inTime = (work) => inTime(this.orFail(work), this.#link.limit);
	/** What `has` gives when it is not undefined: Roam tells its plugins some time after the attach. */
	async told(has, what = "if it has the plugin") {
		for (const end = Date.now() + (this.#link.limit ?? ANSWER_MS); this.connected && Date.now() < end; await sleep(20))
			if (has() !== undefined) return has();
		throw new Error(this.connected ? `it did not tell ${what}` : NO_LINK);
	}
	end() {
		const shows = this.state.isStreaming && !this.over;
		this.over = true;
		// pi takes "Working" from the screen only at this event, and the new session does not send it.
		if (shows) for (const listener of this.#listeners) void listener({ type: "agent_end", messages: [] });
		this.state.isStreaming = false;
		this.#known.tree ||= this.hasTree;
		this.#known.shown = shows;
		for (const id of this.#branches.ids()) this.#known.entries.add(id);
		this.#gone.resolve();
	}
	get connected() {
		return !this.over && this.#link.isOpen();
	}
	/** Why nothing can go to Roam now; undefined if it can. */
	get shut() {
		if (this.#gate.changing) return CHANGES;
		if (!this.connected) return NO_LINK;
	}
	/** A text that cannot go to Roam. That of a person goes back to the editor. */
	refuse = (text, mentions) => {
		const why = this.shut ?? "Not sent: the session changed after its Enter.";
		if (!origin.getStore()?.extension) return this.#giveBack(text, { why, mentions });
		this.#drop(`A text of an extension did not go to Roam: ${why}`, this.#tell);
	};
	/** The editor holds only texts of the person: of an extension, there is only a notice. */
	#drop(why, tell) {
		if (why !== this.#dropped) tell(why);
		this.#dropped = why;
	}
	/** Esc goes through `session.abort`; pi calls this one only when it throws the session away. */
	abort() {}
	async continue() {}
	reset() {}
	clearSteeringQueue() {}
	clearFollowUpQueue() {}
	clearAllQueues() {}
	hasQueuedMessages = () => false;
	peekQueuedMessages = () => [];

	/** Follows a branch for all time: a run or withdrawn messages can be on a branch that no screen shows. */
	async follow(key, start) {
		if (this.#returned.has(key)) return;
		this.#returned.set(key, undefined); // until Roam tells it
		const { runs, tree } = this.#known;
		if ((this.hasTree || tree) && !runs.has(key)) runs.set(key, undefined); // made after the first list: all in it is new
		this.#branches.start(key, start);
		// The run on the screen at a loss goes on here, so its end is told also if it ended in the loss.
		if (this.#known.shown) this.#show(() => this.#pump.start());
		this.#known.shown = false;
		const branch = this.#link.branch(key);
		await branch.onView((view) => this.see(key, view));
		await branch.onReturned((items) => {
			this.#returned.set(key, items);
			void this.#lookBack(key);
			this.#show(() => this.#tellReturned(key));
		});
		await branch.onModel((choice) => {
			this.#models.set(key, choice);
			this.showModel();
		});
	}
	/** Puts the model of the branch in pi's footer. */
	showModel() {
		this.#show(() => {
			const choice = this.#models.get(this.#key);
			if (choice === undefined) return [];
			this.state.model = choice ? this.#shown(choice) : this.#model;
			this.state.thinkingLevel = choice?.thinking ?? "off";
			return [{ type: "thinking_level_changed", level: this.state.thinkingLevel }]; // pi draws the footer again
		});
	}
	/** Waits until the model of the active branch is here and on the screen: after a move, it comes later than the branch. */
	async modelKnown() {
		for (let n = 0; n < 250 && !this.over && !this.#models.has(this.#key); n++) await sleep(20);
		if (!this.#models.has(this.#key)) throw new Error("it did not tell the model of this branch");
		await this.#queue;
	}
	/** The model of the active branch: `{ provider, model, thinking }`, or null. */
	async choice() {
		await this.modelKnown();
		return this.#models.get(this.#key);
	}
	/**
	 * Sets what `next` makes of the model of now. Each one waits for the value after the one before: 2 fast presses of
	 * Shift+Tab go 2 levels.
	 */
	setModel(next) {
		const work = this.#setting.then(async () => {
			await this.modelKnown();
			const key = this.#key;
			const now = this.#models.get(key);
			const wanted = next(now ?? { thinking: "medium" }); // as Roam, for a session without a model
			await this.#link.branch(key).setModel(wanted);
			// The value can come after the answer. Each new value ends the wait: another client can be faster.
			for (let n = 0; n < 50 && this.#models.get(key) === now && !isDeepStrictEqual(now, wanted); n++) await sleep(20);
		});
		this.#setting = work.catch(() => {});
		return this.orFail(work);
	}
	/** Tells pi that the name of the session is new; it reads the name from `sessionManager`. */
	showName() {
		this.#show(() => [{ type: "session_info_changed" }]);
	}
	/** Ends when Roam compacted the active branch. The notices come from its view (pump.mjs). */
	async compact(instructions) {
		const pump = this.#pump;
		pump.quiet = "next";
		// If there is nothing to compact, Roam makes a compaction, ends it at once and refuses.
		const starts = setTimeout(() => {
			if (pump.quiet !== "next") this.#notice(COMPACTS);
			pump.quiet = undefined;
		}, 500);
		// After the views that wait: the one of the end can be there.
		const answered = (done) => {
			clearTimeout(starts);
			this.#show(() => pump.answered(done));
		};
		try {
			await this.orFail(this.#link.branch(this.#key).compact(instructions));
			answered(true);
		} catch (error) {
			answered(false);
			throw error;
		}
	}
	/** The id of the compaction that Esc cancels; undefined in a run, which Esc stops. */
	get compaction() {
		if (!this.state.isStreaming) return this.#views.get(this.#key)?.docs["pi.live"]?.compactions?.[0]?.taskId;
	}
	/** The next message that the answer offers: only while that answer is the last entry of the branch, and nothing runs. */
	get next() {
		if (this.shut || this.state.isStreaming) return;
		return nextOf(this.#views.get(this.#key)?.entries.at(-1) ?? {});
	}
	/** Roam's answer tells nothing. The end comes from the view. */
	cancelCompaction(task) {
		return this.orFail(this.#link.branch(this.#key).cancelCompaction(task));
	}
	/** Roam's model for pi. One that Roam does not list has no context window here. */
	#shown({ provider, model }) {
		const listed = this.#link.models().find((info) => info.provider === provider && info.model === model);
		const { name = model, reasoning = true, contextWindow = 0 } = listed ?? {};
		// pi hides these 2 levels without a map. Roam offers all levels for each model that thinks.
		const thinkingLevelMap = { xhigh: "xhigh", max: "max" };
		return { ...this.#model, id: clean(model), name: clean(name), reasoning, contextWindow, thinkingLevelMap };
	}
	/** Takes a view of a branch from Roam. */
	see(key, view) {
		this.#views.set(key, view);
		this.#look(key);
		void this.#lookBack(key);
	}
	#person = () => this.told(this.#link.person, "who you are");
	/** Alt+Up: the queued texts of the user, to the editor. */
	async takeBack() {
		const person = await this.#person();
		if (this.shut) throw new Error(this.shut);
		const key = this.#key;
		await this.#copies.press({ returned: [], ...this.#lists(key), person });
		void this.#lookBack(key);
	}
	/** An id is of 1 branch of 1 session. */
	#place = (key) => `${this.#link.session} ${key}`;
	#lists(key) {
		const [view, returned] = [this.#views.get(key), this.#returned.get(key)];
		return { view, ...(returned && { returned }), key: this.#place(key), branch: this.#link.branch(key), inTime: this.inTime };
	}
	/** The copies that had no answer: Roam can tell now where the text is. */
	async #lookBack(key) {
		if (this.#copies.isIdle) return;
		const person = await this.#person().catch(() => {});
		const lists = this.#lists(key);
		if (person && lists.view && lists.returned) await this.#copies.look({ ...lists, person });
	}
	#look(key) {
		let view;
		this.#show(async () => {
			view = this.#views.get(key);
			if (view === undefined) return [];
			view = { ...view, entries: [...(await this.#gap(key, view)), ...view.entries] };
			return key === this.#key ? this.#pump.read(view) : this.#aside(key, view);
		});
		this.#show(() => {
			const why = view && key === this.#key ? this.#pump.failure(view) : undefined;
			if (why !== undefined) this.#notice(`The run on Roam failed: ${why}`);
			return [];
		});
	}
	/** A view holds only the newest entries. After a pause (Ctrl+Z), older ones can be new here too. */
	async #gap(key, { before = 0 }) {
		const from = this.#branches.newest(key) + 1;
		if (before < from) return [];
		try {
			return await this.#link.branch(key).history(from, before);
		} catch (error) {
			this.#notice(`Some messages do not show here. See them on the web page: ${error.message}`);
			return [];
		}
	}
	/** A view of a branch that is not on the screen: only /tree gets it. A new message or a new run gives a notice. */
	#aside(key, { entries, docs }) {
		const here = new Set(this.#branches.ids());
		const fresh = entries.filter((e) => !here.has(e.id));
		this.#branches.add(key, fresh, this.#branches.newest(key));
		const run = docs["pi.live"]?.run?.taskId;
		const { runs, entries: old } = this.#known;
		// The first view of a branch gives what was there before.
		const said = runs.has(key) ? textOf(fresh.filter((e) => !old.has(e.id)).flatMap(messagesOf)) : "";
		if (said || (run !== undefined && run !== runs.get(key)))
			this.#notice(`There is activity on another branch of this session${said && `: "${said}"`}. Go to it with /tree.`);
		runs.set(key, run);
		return [];
	}
	#tellReturned(key) {
		const { own, others } = this.#copies.sort(this.#place(key), this.#returned.get(key) ?? []);
		const count = `Roam holds ${own.length} withdrawn messages`;
		const said = own.map((item) => `"${item.said}"`).join(", ");
		const here = `${count}. Alt+Up takes them back.`;
		const there = `${count} of another branch: ${said}. Go to it with /tree, then press Alt+Up.`;
		const left = `Roam holds ${others.length} withdrawn messages of an extension. Alt+Up leaves them there.`;
		const text = [own.length > 0 && (key === this.#key ? here : there), others.length > 0 && left].filter(Boolean).join(" ");
		if (text && text !== this.#told.get(key)) this.#notice(text);
		this.#told.set(key, text);
		return [];
	}

	/** Looks if the session is still on the branch of this screen. In a stop or a move, that comes at its end. */
	checkMain() {
		if (this.over || this.#open > 0 || this.#link.main() === this.#key) return;
		const who = this.#tried ? "The session moved: your move in /tree came late, or another client moved it." : "Another client moved the session.";
		this.#moved(`${who} Start again.`);
	}
	async #during(work) {
		this.#open++;
		try {
			return await work();
		} finally {
			this.#open--;
			this.checkMain();
		}
	}
	/** Esc: stops the run on Roam and waits until its end is on the screen. */
	stop(settled) {
		const work = this.#during(async () => {
			try {
				await this.#link.branch(this.#key).abort();
			} catch (error) {
				return this.#notice(`Roam did not stop the run: ${error.message}`);
			}
			await settled();
		});
		return this.orOver(work);
	}
	/** `work`: a step of a select of a branch: the stop of the run, then the move. */
	select(work) {
		this.moving = this.orOver(work.then(() => this.#queue));
		return work;
	}
	/**
	 * Moves the session to the branch for an entry of pi's tree. `navigate` is pi's own move, for the screen. The views
	 * wait until pi drew the history of the branch. `question`: for a summary; it gets the branch and its end after the move.
	 */
	async move(piId, navigate, question) {
		const { promise, resolve } = Promise.withResolvers();
		this.#show(async () => {
			const failed = ({ message, late }) => {
				if (late) this.#notice(`Result of the move unknown: Roam ${message.slice(3)}. If the session moves late, this terminal ends.`);
				else this.#notice(`Roam did not move the session: ${message}`);
				return { cancelled: true };
			};
			resolve(await this.#during(() => this.#move(piId, navigate, question)).catch(failed));
			await new Promise(setImmediate); // pi draws in the same turn as the answer
			for (const key of this.#returned.keys()) this.#tellReturned(key);
			return [];
		});
		return (await this.orOver(promise)) ?? { cancelled: true };
	}
	async #move(piId, navigate, question) {
		const old = this.#key;
		if (this.#link.main() !== old) throw new Error("another client moved it");
		const target = this.#branches.target(piId);
		this.#tried = true;
		// 1 call only. After an error the move can be done, and then `main` ends this terminal.
		const { tree, summary } = this.#link;
		const key = await inTime(question ? summary.move({ ...question, ...target }) : tree.move(target), this.#link.limit);
		for (let n = 0; n < 250 && key !== old && this.#link.main() === old; n++) await sleep(20); // it can come after the answer
		if (this.#link.main() !== key) throw new Error("its new branch is not active");
		const result = await navigate();
		this.#known.runs.set(old, undefined);
		this.#key = key;
		this.#tried = false;
		this.#branches.start(key, target.at);
		this.#pump = new Pump(this.#branches.ids());
		this.follow(key, target.at).catch((error) => this.#notice(`Roam does not send the branch: ${error.message}`));
		this.#look(key);
		this.showModel();
		if (question) Object.assign(question, { to: key, at: target.at });
		return result;
	}

	/** Sends a text 1 time. It never fails: a text without an answer goes to the editor, or waits in `unanswered`. */
	async #send(text, whenBusy) {
		const { mentions = [], extension } = origin.getStore() ?? {};
		if (this.shut) return this.refuse(text, mentions);
		this.#dropped = undefined;
		const id = randomUUID();
		// The end of this send belongs to the branch that it went to.
		const [key, pump] = [this.#key, this.#pump];
		const branch = this.#link.branch(key);
		if (extension) this.#copies.extensions.add(text);
		else this.#unanswered.set(id, { text, mentions });
		pump.pending++;
		try {
			await branch.submit(once(partsOf(text, mentions)), whenBusy, id);
			this.#unanswered.delete(id);
			// Without this id the send is still done; only the end of the run can show too early.
			const newest = await branch.newest().catch(() => 0);
			pump.newest = Math.max(pump.newest, newest);
		} catch (error) {
			const why = "Roam did not confirm a text of an extension. It can be in the session.";
			if (extension) return this.#drop(why, this.connected ? this.#tell : this.#later);
			if (!this.connected) return;
			this.#unanswered.delete(id);
			const look = "The message is in the editor again. Look in the session before you send it again.";
			this.#giveBack(text, { why: `${look} Roam did not confirm it: ${error.message}`, mentions, mayBeSent: true });
		} finally {
			pump.pending--;
			this.#look(key);
		}
	}

	/** Runs a `!command` on Roam. pi's own way runs it on this machine without its part, and writes the result into the local copy. */
	runCommand = async (text, onChunk, { operations } = {}) => {
		if (!operations?.id) throw new Error(NO_PART);
		if (this.command) throw new Error("Another command runs. Press Esc to stop it.");
		const { signal } = (this.command = new AbortController());
		this.#commands.add(operations.id);
		try {
			await this.moving;
			if (this.shut) throw new Error(this.shut);
			const result = await operations.exec(text, "", { onData: (data) => onChunk?.(clean(data)), signal });
			return { ...result, output: clean(result.output) };
		} catch (error) {
			if (!this.#link.isOpen()) this.#later(`!${short(text)}: ${error.message}`);
			else if (signal.aborted) return { output: "", exitCode: undefined, cancelled: true, truncated: false };
			throw error;
		} finally {
			this.command = undefined;
			this.#commandEnd = Date.now();
		}
	};
	/** Esc: true if it was for a `!command`, also for one that ended before the person saw it (model/Command.tla). `isSummary`: a call for a summary goes on. */
	stopsCommand(isSummary) {
		this.command?.abort();
		const isLate = !this.command && Date.now() - this.#commandEnd < 1000 && (this.state.isStreaming || this.compaction !== undefined || isSummary);
		if (isLate) this.#notice("The command ended just now, so this Esc did nothing.");
		return isLate || this.command !== undefined;
	}

	/** Sends the events on, one at a time and in order. `events` runs in its turn, so it sees the newest state. */
	#show(events) {
		this.#queue = this.#queue
			.then(async () => {
				for (const event of this.over ? [] : await events()) if (!this.over) await this.#emit(event);
			})
			.catch((error) => this.#notice(`pi could not show a change: ${error.message}`));
	}
	async #emit(event) {
		const { state } = this;
		if (event.type === "roam_entry") return this.#branches.note(this.#key, event.id);
		if (event.type === "roam_notice") return this.#notice(event.text);
		if (event.type === "roam_chat") {
			const message = drawn(event.message);
			for (const listener of this.#commands.has(event.message.id) ? [] : this.#listeners) await listener({ type: "message_start", message });
			return this.#branches.put(event.message);
		}
		if (event.type === "agent_start") {
			state.isStreaming = true;
			this.#idle = Promise.withResolvers();
		} else if (event.type === "message_start" || event.type === "message_update") state.streamingMessage = event.message;
		else if (event.type === "message_end") {
			state.streamingMessage = undefined;
			state.messages.push(event.message);
		} else if (event.type === "tool_execution_start") state.pendingToolCalls.add(event.toolCallId);
		else if (event.type === "tool_execution_end") state.pendingToolCalls.delete(event.toolCallId);
		for (const listener of this.#listeners) await listener(event);
		if (event.type !== "agent_end") return;
		state.isStreaming = false;
		state.streamingMessage = undefined;
		state.pendingToolCalls.clear();
		// A message sent while the end was shown is still queued.
		if (this.#pump.pending === 0) this.clearShownQueue();
		this.#idle.resolve();
		// In this queue: a slow handler ends before the start of the next run.
		if (!this.over) await this.settled(this.#pump.aborted);
	}
}

/** Joins a real AgentSession to its RoamAgent: the "roam" members of deny.mjs, and the refusals. */
export function joinRoam({ session, agent, link, summary, notice, once, holdsBack, images, enterOf, giveBack }) {
	const own = {
		prompt: session.prompt.bind(session),
		waitForIdle: session.waitForIdle.bind(session),
		clearQueue: session.clearQueue.bind(session),
		navigateTree: session.navigateTree.bind(session),
	};
	// A run of another client is not a run of AgentSession, but Esc and Enter must see it.
	for (const [name, busy] of [["isStreaming", true], ["isIdle", false]]) {
		const { get } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), name);
		Object.defineProperty(session, name, { get: () => (agent.state.isStreaming ? busy : get.call(session)) });
	}
	// Such a run can start just before a prompt: then the prompt steers, and does not fail.
	const send = async (text, options, meant = true) => {
		await agent.moving; // a text typed during a move goes to the new branch
		if (!meant || agent.shut) return agent.refuse(text, origin.getStore().mentions);
		return own.prompt(text, { ...options, streamingBehavior: options?.streamingBehavior ?? "steer" });
	};
	/** The text and its names, with the skill of a "/skill:name words"; undefined if it went back to the editor. */
	const named = async (text, mentions) => {
		const [, name, words] = text.match(/^\/skill:(\S*)\s*(.*)$/s) ?? [];
		if (name === undefined || agent.shut) return { text, mentions };
		try {
			const skills = await agent.told(link.skills, "its skills");
			if (agent.shut) throw new Error(agent.shut);
			const skill = skills && skills.find(({ label }) => label === name);
			if (!skill) throw new Error(`Roam has no skill "${name}". Type @ for the names.`);
			return { text: `@${name}${words && ` ${words}`}`, mentions: [...mentions, skill.mention] };
		} catch (error) {
			giveBack(text, { why: agent.shut ?? `Not sent: ${error.message}`, mentions });
		}
	};
	/** The last text that waits for the skills: the next ones go after it. */
	let before;
	session.prompt = async (text, options) => {
		if (options?.source === "extension") {
			if (options.images) return once(EXTENSION.image);
			return origin.run({ extension: true }, () => send(text, options));
		}
		const { meant, mentions } = enterOf(text);
		if (meant && !agent.shut) {
			text = images.enter(text, mentions, (why) => void giveBack(text, { why, mentions }));
			if (text === undefined || holdsBack(text, mentions)) return;
		}
		let own = { text, mentions };
		if (meant && (before || text.startsWith("/skill:"))) {
			const turn = Promise.resolve(before).then(() => named(text, mentions));
			before = turn;
			own = await turn;
			if (before === turn) before = undefined;
		}
		if (own) return origin.run({ mentions: own.mentions }, () => send(own.text, options, meant));
	};
	Object.defineProperty(session, "isBashRunning", { get: () => agent.command !== undefined });
	session.abortBash = () => agent.command?.abort();
	session.executeBash = agent.runCommand;
	const { extensionRunner } = session;
	const emit = extensionRunner.emit.bind(extensionRunner);
	agent.settled = (aborted) => emit({ type: "agent_settled", aborted });
	// pi tells `agent_settled` only of its own prompt, and also at a loss. The last 2 can cancel what Roam did already.
	const silent = ["agent_settled", "session_before_switch", "session_before_tree"];
	extensionRunner.emit = async (event) => {
		if (!silent.includes(event.type) && !(agent.over && event.type === "agent_end")) return emit(event);
	};
	session.waitForIdle = async () => {
		await agent.waitForIdle();
		await own.waitForIdle();
	};
	agent.clearShownQueue = own.clearQueue;
	// Esc takes the queued texts for the editor, but Roam keeps them too (`returned`): the user could send them 2 times.
	session.clearQueue = () => ({ steering: [], followUp: [] });

	/** The branches come after the word that the server has them. */
	const hasTree = () => agent.hasTree || (link.tree.isServed() === false ? false : undefined);
	const cannotMove = async () => {
		if (agent.shut) return agent.shut;
		try {
			if (!(await agent.told(hasTree))) return "This Roam server has no tree plugin.";
		} catch (error) {
			return `Roam did not move the session: ${error.message}`;
		}
		if (!link.tree.mayMove()) return "You cannot move this session: you have no right to configure it.";
	};
	// A select in /tree stops the run before it calls `navigateTree`. When that call gets a refusal, the run must
	// continue. pi asks this setting first, in the same step, so an `abort` in that step is not an Esc.
	let refusal;
	let isSelect = false;
	session.settingsManager.getBranchSummarySkipPrompt = () => {
		refusal = cannotMove();
		isSelect = true;
		queueMicrotask(() => (isSelect = false));
		return true;
	};
	session.abort = async () => {
		const stop = async () => agent.over || agent.stop(session.waitForIdle);
		if (!isSelect) return stop();
		const work = refusal.then((why) => why ?? stop());
		void agent.select(work.then(() => new Promise(setImmediate))); // pi's `navigateTree` comes before that, or never
		await work;
	};
	const navigate = async (id) => {
		const question = refusal && link.summary?.isServed() ? { id: randomUUID() } : undefined;
		const asked = refusal ?? cannotMove(); // an extension moves without the question
		refusal = undefined;
		const why = (await asked) ?? (session.isStreaming ? "The run did not stop, so the session did not move." : undefined);
		if (why === undefined) {
			const result = await agent.move(id, () => own.navigateTree(id), question);
			if (question?.to) void summary.ask(question);
			return result;
		}
		notice(why);
		return { cancelled: true };
	};
	session.navigateTree = (id) => agent.select(navigate(id));
	apply(session, SESSION, notice);
	apply(session, EXTENSION.session, once);
}
