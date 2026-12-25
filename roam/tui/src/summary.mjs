// "Summarize branch?" after a select in /tree: pi's question, but the plugin on Roam makes the call. The rules are those of
// `Term` in ../../tree/model/Summary.tla: each "yes" gets a summary or 1 notice, also after a lost answer.
import { setTimeout as sleep } from "node:timers/promises";
import { ANSWER_MS, inTime } from "./connection.mjs";
import { line } from "./mirror.mjs";

/** The limit of the call (../../tree/summary.ts), and the time of an answer. */
const CALL_MS = 120_000 + ANSWER_MS;
const [NO, YES, OWN] = ["No summary", "Summarize", "Summarize with custom prompt"];
const GOES = "Roam summarizes the branch that you left. It does not come if you send a message first. Esc cancels it.";

export class BranchSummary {
	/** The agent and the link of the screen, after the notices of its start. */
	screen;
	#call;
	#ui;
	#notice;

	constructor({ ui, notice }) {
		this.#ui = ui;
		this.#notice = notice;
	}

	/** If a call goes on for the session on the screen. */
	get open() {
		return this.#call !== undefined && this.#call.session === this.screen.link.session;
	}
	/** The end comes from the call itself. */
	cancel = () => this.screen.link.summary.cancel({ id: this.#call.id });

	/** `question`: the `id` of the move, its branch `to`, and the entry `at` its end. Nothing waits for this. */
	async ask(question) {
		const { agent, link } = this.screen;
		const words = await this.#choose(agent);
		if (words === undefined || agent.over) return;
		const call = { ...question, session: link.session };
		this.#call = call;
		this.#notice(GOES);
		const { done, why } = await this.#end(call, words);
		if (this.#call === call) this.#call = undefined;
		if (!done) this.#notice(why);
	}
	/** What pi asks, in its words. The own prompt, "" without one, or undefined for no summary. */
	async #choose(agent) {
		while (!agent.over) {
			const choice = await agent.orOver(this.#ui().select("Summarize branch?", [NO, YES, OWN]));
			if (choice === YES) return "";
			if (choice !== OWN) return;
			const words = await agent.orOver(this.#ui().editor("Custom summarization instructions"));
			if (words !== undefined) return words;
		}
	}
	/** The call can go on without its answer. Then only the id tells the end, and Roam closes one that did not start. */
	async #end({ id, to, at, session }, words) {
		let { agent, link } = this.screen;
		const ms = link.limit ?? CALL_MS;
		let end = Date.now() + ms;
		let work = link.summary.start({ id, ...(words && { instructions: words }) });
		for (;;) {
			try {
				const { done, why } = await inTime(agent.orFail(work), end - Date.now());
				return { done, why: `No summary of the branch that you left: ${line(why ?? "")}.` };
			} catch (error) {
				if (error.late && agent.connected)
					return { why: `Result of the summary unknown: Roam gave no answer in ${ms / 1000} s. It can still come.` };
			}
			const isHere = () => this.screen.agent.connected && this.screen.link.session === session;
			do await sleep(500, undefined, { ref: false });
			while (!isHere());
			if (this.screen.agent !== agent) end = Date.now() + ms;
			({ agent, link } = this.screen);
			work = link.summary.ended({ id, to, at });
		}
	}
}
