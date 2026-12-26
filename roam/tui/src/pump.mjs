// Views of a Roam conversation -> the events of pi's agent. Pure: the caller sends the events on.
import { isCommand, line, messagesOf } from "./mirror.mjs";

export const COMPACTS = "Roam compacts the conversation.";
const NONE = "A compaction on Roam ended without a summary.";
const COMPACTED = "Roam compacted the conversation. The model now gets a summary of the older messages.";

/** The messages that wait in Roam's queue. A write is not one: it is a summary that waits for the next step of a run. */
export const queued = ({ docs }) => (docs["pi.inbox"]?.items ?? []).filter(({ mode }) => mode !== "write");

const isAside = ({ role }) => ["custom", "bashExecution", "branchSummary"].includes(role);

export class Pump {
	running = false;
	/** Submits of this terminal that have no answer yet, or whose newest entry id is not read yet. */
	pending = 0;
	/** The newest entry id read after an answer: a view without it is too old to settle on. */
	newest = 0;
	/** A Stop ended the last run. */
	aborted = false;
	#known;
	#failed;
	/** The compaction of this terminal: "next" until a view has it, then its id. No notice of it before the answer, except its summary. */
	quiet;
	/** It ended without a summary, and Roam did not answer yet. */
	#unsaid = false;
	/** The compactions that go on, and the entries that wait for the end of a step of the run. */
	#compactions = new Set();
	#writes = new Set();
	#streaming = false;
	#last;

	constructor(known) {
		this.#known = new Set(known);
	}

	/** Starts the run on the screen; nothing if it is there already. */
	start() {
		if (this.running) return [];
		this.running = true;
		return [{ type: "agent_start" }, { type: "turn_start" }];
	}

	/**
	 * What is new in `view`. The same view again gives only the end, when it settles now. "roam_entry" is not for pi:
	 * it tells that all messages of this entry went out. "roam_chat" is a message between people, a `!command`, or the summary of a branch: it is not a part of a run.
	 * "roam_notice" tells of a compaction, or of a name that Roam could not read.
	 */
	read(view) {
		const live = view.docs["pi.live"] ?? {};
		const fresh = view.entries.filter((e) => !this.#known.has(e.id));
		for (const entry of fresh) this.#known.add(entry.id);
		const messages = fresh.map(messagesOf);
		const events = this.#compacts(view, fresh);
		if (live.run !== undefined || !messages.flat().every(isAside)) events.push(...this.start());
		for (const [i, entry] of fresh.entries()) {
			for (const message of messages[i]) events.push(...this.#whole(message));
			events.push({ type: "roam_entry", id: entry.id });
			if (entry.kind === "pi.compaction") events.push({ type: "roam_notice", text: COMPACTED });
			for (const { label, outcome } of entry.data?.mentions ?? [])
				if (!["expanded", "cut"].includes(outcome))
					events.push({ type: "roam_notice", text: `The model did not get "@${line(label)}": ${outcome}.` });
		}
		if (live.run !== undefined && live.generation?.message?.content)
			events.push(...this.#update(messagesOf({ model: [live.generation.message] })[0]));
		if (this.running && this.#settled(view)) {
			this.aborted = live.runFailure?.reason === "aborted"; // Roam deletes it at the start of a run
			events.push(...this.#end());
		}
		return events;
	}

	/** Why the newest run failed, 1 time. The first view gives only what failed before the attach. */
	failure({ entries, docs }) {
		const failed = docs["pi.live"]?.runFailure;
		const old = this.#failed;
		this.#failed = failed?.taskId ?? old ?? 0;
		// "aborted" is a Stop.
		if (old === undefined || !failed || failed.taskId === old || failed.reason === "aborted") return;
		const { reason, detail = reason.replaceAll("_", " ") } = failed;
		const shows = (m) => m.role === "assistant" && m.stopReason === "error" && m.errorMessage === detail;
		return reason === "model_error" && entries.some((e) => e.model?.some(shows)) ? undefined : detail;
	}

	/**
	 * No text match, because Roam gives no link from a submit to its entry. Settled does not mean "in the transcript":
	 * a Stop can withdraw a prompt.
	 */
	#settled(view) {
		const seen = (view.entries.at(-1)?.id ?? 0) >= this.newest;
		return this.pending === 0 && seen && view.docs["pi.live"]?.run === undefined && queued(view).length === 0;
	}

	/** Roam answered the /compact of this terminal. `done`: also if a client cancelled it. A refusal has its own notice. */
	answered(done) {
		const tells = done && this.#unsaid;
		this.#unsaid = false;
		if (done || this.quiet === "next") this.quiet = undefined;
		return tells ? [{ type: "roam_notice", text: NONE }] : [];
	}

	/** The summary comes in the view of the end. In a run, that view has a new queued write, and the summary comes later. */
	#compacts({ docs }, fresh) {
		const [tasks, writes] = [this.#compactions, this.#writes];
		const live = docs["pi.live"]?.compactions ?? [];
		if (this.quiet === "next") this.quiet = live.find((task) => task.trigger === "manual")?.taskId ?? "next";
		this.#compactions = new Set(live.map((task) => task.taskId));
		this.#writes = new Set((docs["pi.inbox"]?.items ?? []).filter((item) => item.mode === "write" && !isCommand(item.entry)).map((item) => item.id));
		const isNew = (old) => (id) => !old.has(id) && id !== this.quiet;
		const summary = fresh.some((entry) => entry.kind === "pi.compaction") || [...this.#writes].some(isNew(writes));
		const texts = [];
		if ([...this.#compactions].some(isNew(tasks))) texts.push(COMPACTS);
		if (!summary && [...tasks].some(isNew(this.#compactions))) texts.push(NONE);
		if (!summary && tasks.has(this.quiet) && !this.#compactions.has(this.quiet)) this.#unsaid = true;
		return texts.map((text) => ({ type: "roam_notice", text }));
	}

	#update(message) {
		const start = this.#streaming ? [] : [{ type: "message_start", message }];
		this.#streaming = true;
		return [...start, { type: "message_update", message, assistantMessageEvent: { type: "start", partial: message } }];
	}

	#whole(message) {
		if (isAside(message)) return [{ type: "roam_chat", message }];
		const ends = [{ type: "message_start", message }, { type: "message_end", message }];
		if (message.role === "user") return ends;
		if (message.role === "toolResult") {
			const { toolCallId, toolName, content, details, isError, durationMs } = message;
			const end = { type: "tool_execution_end", toolCallId, toolName, result: { content, details }, isError };
			return [{ ...end, ...(durationMs !== undefined && { durationMs }) }, ...ends];
		}
		const events = [...this.#update(message), { type: "message_end", message }];
		this.#streaming = false;
		this.#last = message;
		for (const c of message.content)
			if (c.type === "toolCall")
				events.push({ type: "tool_execution_start", toolCallId: c.id, toolName: c.name, args: c.arguments });
		return events;
	}

	#end() {
		const turn = this.#last ? [{ type: "turn_end", message: this.#last, toolResults: [] }] : [];
		this.running = this.#streaming = false;
		this.#last = undefined;
		return [...turn, { type: "agent_end", messages: [] }];
	}
}
