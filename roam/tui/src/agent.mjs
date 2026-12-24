// The engine below pi's real AgentSession: the public shape of pi-agent-core's Agent, but Roam does the work.
import { randomUUID } from "node:crypto";
import { apply, SESSION } from "./deny.mjs";
import { Pump } from "./pump.mjs";

export const noModel = () => {
	throw new Error("pi-roam-tui never calls a model on this machine");
};
const textOf = (messages) =>
	[messages]
		.flat()
		.filter((m) => m.role === "user")
		.flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((c) => c.type === "text").map((c) => c.text)))
		.join("\n");

export class RoamAgent {
	steeringMode = "one-at-a-time";
	followUpMode = "one-at-a-time";
	streamFunction = noModel;
	/** Texts sent without an answer from Roam, by request id. The program prints them when the connection is lost. */
	unanswered = new Map();
	/** The user quits: pi stops the run first, but here the run belongs to the session and other people watch it. */
	leaving = false;
	/** AgentSession's own `clearQueue`, for the end of a run. */
	clearShownQueue = () => {};
	#listeners = new Set();
	#link;
	#notice;
	#pump;
	#view = { entries: [], docs: {} };
	#queue = Promise.resolve();
	#idle = Promise.withResolvers();

	constructor({ link, known, model, sessionManager, notice }) {
		this.#link = link;
		this.#notice = notice;
		this.#pump = new Pump(known);
		this.#idle.resolve();
		this.sessionId = sessionManager.getSessionId();
		this.state = {
			...{ systemPrompt: "", model, thinkingLevel: "off", tools: [], isStreaming: false },
			...{ messages: sessionManager.buildSessionContext().messages, streamingMessage: undefined },
			...{ pendingToolCalls: new Set(), errorMessage: undefined },
		};
	}

	subscribe(listener) {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}
	async prompt(messages) {
		const sent = this.#send(textOf(messages), "followUp");
		this.#show(() => this.#pump.start());
		try {
			await sent;
		} finally {
			await this.waitForIdle();
		}
	}
	steer(message) {
		this.#send(textOf(message), "steer").catch((error) => this.#notice(error.message));
	}
	followUp(message) {
		this.#send(textOf(message), "followUp").catch((error) => this.#notice(error.message));
	}
	/** After the events that wait now, the run on the screen is over or was never there. */
	async waitForIdle() {
		await this.#queue;
		await this.#idle.promise;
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

	/** Takes a view of the conversation from Roam. */
	see(view) {
		this.#view = view;
		this.#look();
	}
	#look() {
		let view;
		this.#show(async () => {
			view = this.#view;
			view = { ...view, entries: [...(await this.#gap(view)), ...view.entries] };
			return this.#pump.read(view);
		});
		this.#show(() => {
			const why = this.#pump.failure(view);
			if (why !== undefined) this.#notice(`The run on Roam failed: ${why}`);
			return [];
		});
	}
	/** A view holds only the newest entries. After a pause (Ctrl+Z), older ones can be new here too. */
	async #gap({ before = 0 }) {
		const from = this.#pump.shown + 1;
		if (before < from) return [];
		try {
			return await this.#link.history(from, before);
		} catch (error) {
			this.#notice(`Some messages do not show here. See them on the web page: ${error.message}`);
			return [];
		}
	}

	async #send(text, whenBusy) {
		const id = randomUUID();
		this.unanswered.set(id, text);
		this.#pump.pending++;
		try {
			await this.#link.submit(text, whenBusy, id);
			this.unanswered.delete(id);
			// Without this id the send is still done; only the end of the run can show too early.
			const newest = await this.#link.newest().catch(() => 0);
			this.#pump.newest = Math.max(this.#pump.newest, newest);
		} catch (error) {
			if (this.#link.isOpen()) this.unanswered.delete(id); // Roam refused it, and the error shows the text
			throw new Error(`Roam did not take the message "${text}": ${error.message}`);
		} finally {
			this.#pump.pending--;
			this.#look();
		}
	}

	/** Sends the events on, one at a time and in order. `events` runs in its turn, so it sees the newest state. */
	#show(events) {
		this.#queue = this.#queue
			.then(async () => {
				for (const event of await events()) await this.#emit(event);
			})
			.catch((error) => this.#notice(`pi could not show a change: ${error.message}`));
	}
	async #emit(event) {
		const { state } = this;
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
	}
}

/** Joins a real AgentSession to its RoamAgent: the "roam" members of deny.mjs, and the refusals. */
export function joinRoam({ session, agent, link, notice }) {
	const own = {
		prompt: session.prompt.bind(session),
		waitForIdle: session.waitForIdle.bind(session),
		clearQueue: session.clearQueue.bind(session),
	};
	// A run of another client is not a run of AgentSession, but Esc and Enter must see it.
	for (const [name, busy] of [["isStreaming", true], ["isIdle", false]]) {
		const { get } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), name);
		Object.defineProperty(session, name, { get: () => (agent.state.isStreaming ? busy : get.call(session)) });
	}
	// Such a run can start just before a prompt: then the prompt steers, and does not fail.
	session.prompt = (text, options) => own.prompt(text, { streamingBehavior: "steer", ...options });
	session.waitForIdle = async () => {
		await agent.waitForIdle();
		await own.waitForIdle();
	};
	agent.clearShownQueue = own.clearQueue;
	// Esc takes the queued texts for the editor, but Roam keeps them too (`returned`): the user could send them 2 times.
	session.clearQueue = () => ({ steering: [], followUp: [] });

	// A select in /tree stops the run before it calls `navigateTree`, which is refused here. pi asks this setting
	// first, in the same step, so an `abort` in that step is not an Esc.
	let treeSelect = false;
	const { settingsManager } = session;
	settingsManager.getBranchSummarySkipPrompt = () => {
		treeSelect = true;
		queueMicrotask(() => (treeSelect = false));
		return true;
	};
	session.abort = async () => {
		if (treeSelect || agent.leaving) return;
		try {
			await link.abort();
		} catch (error) {
			return notice(`Roam did not stop the run: ${error.message}`);
		}
		await session.waitForIdle();
	};
	apply(session, SESSION, notice);
}
