// "Summarize branch?" after a select in /tree: pi's question, but the plugin on Roam makes the call. The rules are those of
// `Term` in ../../tree/model/Summary.tla: each "yes" gets a summary or 1 notice, also after a lost answer.
import { setTimeout as sleep } from "node:timers/promises";
import { ExtensionEditorComponent } from "@earendil-works/pi-coding-agent";
import { ANSWER_MS, inTime } from "./connection.mjs";
import { line } from "./mirror.mjs";

/** The limit of the call (../../tree/summary.ts), and the time of an answer. */
const CALL_MS = 120_000 + ANSWER_MS;
const [NO, YES, OWN] = ["No summary", "Summarize", "Summarize with custom prompt"];
const GOES = "Roam summarizes the branch that you left. It does not come if you send a message first. Esc cancels it.";

const FORGOT = "Roam does not know the question now. Go back to that branch in /tree, then select this one again";

const none = (why) => `No summary of the branch that you left: ${line(why)}.`;
const AGAIN = Symbol("a new attach");

export class BranchSummary {
	/** The agent of the screen that got the question; undefined without one. On a newer screen, an Enter in the editor is for the question. */
	asked;
	/** The agent and the link of the screen, after the notices of its start. */
	#screen;
	#next = Promise.withResolvers();
	#call;
	/** The box of the last own prompt, until a summary comes: its text is there for the next question. */
	#own;
	#user;
	constructor({ ui, notice }) {
		this.#user = { ui, notice };
	}
	show(screen) {
		this.#screen = screen;
		this.#next.resolve(AGAIN);
		this.#next = Promise.withResolvers();
	}
	/** If a call goes on for the session on the screen. */
	get open() {
		return this.#call !== undefined && this.#call.session === this.#screen.link.session;
	}
	/** The end comes from the call itself. */
	cancel = () => this.#screen.link.summary.cancel({ id: this.#call.id });

	/** `question`: the `id` of the move, its branch `to`, and the entry `at` its end. `box`: that of an own prompt that Roam refused. */
	async ask(question, box) {
		this.asked = this.#screen.agent;
		let words;
		try {
			words = await this.#answer(question, box);
		} catch (error) {
			this.#user.notice(none(error.message));
		} finally {
			this.asked = undefined;
		}
		if (words === undefined) return;
		const call = (this.#call = { ...question, session: this.#screen.link.session });
		this.#user.notice(GOES);
		const { done, why, refused } = await this.#end(call, words);
		if (this.#call === call) this.#call = undefined;
		if (done) this.#own = undefined;
		else this.#user.notice(why);
		if (refused && words) await this.ask(question, this.#own);
	}
	/**
	 * What pi asks, in its words. The own prompt, "" without one, or undefined for no summary. A new attach closes pi's
	 * dialogs, so an open one comes again, if the session is still there. During the cut, the first one takes an answer.
	 */
	async #answer({ id, to }, box) {
		for (let words; ; ) {
			const { agent, link } = this.#screen;
			const next = this.#next.promise;
			const check = async () => {
				if (!(await agent.told(link.summary.isServed))) return "this Roam server has no plugin for it now";
				if (link.main() !== to) return "the session moved again";
				if (!(await agent.inTime(link.summary.knows({ id })))) return FORGOT;
			};
			const why = await check().catch((error) => (agent.connected ? error.message : AGAIN));
			if (why && why !== AGAIN) return this.#user.notice(none(why));
			if (!why && words !== undefined) return words;
			const said = await (why ? next : Promise.race([next, box ? box() : this.#user.ui().select("Summarize branch?", [NO, YES, OWN])]));
			if (said === AGAIN) continue;
			if (box && said === undefined) box = this.#own = undefined;
			else if (box) this.#own = this.#box((words = said));
			else if (said === OWN) box = this.#own ??= this.#box();
			else if (said === YES) words = "";
			else return;
		}
	}
	/** pi's text box. The same one each time, so a cut does not take its text. */
	#box(text) {
		let [box, close] = [];
		const message = "Custom summarization instructions";
		const show = (tui, _theme, keys, done) => {
			close = done;
			return (box ??= new ExtensionEditorComponent(tui, keys, message, text, (words) => close(words), () => close()));
		};
		return () => this.#user.ui().custom(show, { blocked: { kind: "question", message } });
	}
	/** The call can go on without its answer. Then only the id tells the end, and Roam closes one that did not start. */
	async #end({ id, to, at, session }, words) {
		let { agent, link } = this.#screen;
		const ms = link.limit ?? CALL_MS;
		let end = Date.now() + ms;
		let work = link.summary.start({ id, ...(words && { instructions: words }) });
		for (;;) {
			try {
				const { done, why } = await inTime(agent.orFail(work), end - Date.now());
				return { done, why: none(why ?? "") };
			} catch (error) {
				if (error.code === "invalid") return { why: none(error.message), refused: true };
				if (error.late && agent.connected)
					return { why: `Result of the summary unknown: Roam gave no answer in ${ms / 1000} s. It can still come.` };
			}
			do await sleep(500, undefined, { ref: false });
			while (!this.#screen.agent.connected || this.#screen.link.session !== session);
			if (this.#screen.agent !== agent) end = Date.now() + ms;
			({ agent, link } = this.#screen);
			work = link.summary.ended({ id, to, at });
		}
	}
}
