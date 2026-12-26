// What a command or a key of pi does on Roam: 1 call. The screen shows the new value only when Roam has it (agent.mjs).
import { THINKING_LEVELS } from "@earendil-works/pi-roam/v1/harness";
import { CHANGES, NO_LINK } from "./deny.mjs";
import { line } from "./mirror.mjs";

/** [label, value] for each value. pi gives the label of a select back, so no 2 are equal. */
function rowsOf(values, labelOf) {
	const rows = new Map();
	for (const value of values) {
		const text = labelOf(value);
		let label = text;
		for (let n = 2; rows.has(label); n++) label = `${text} (${n})`;
		rows.set(label, value);
	}
	return [...rows];
}
/** The rows of /model: [label, model]. */
export const modelRows = (models) => rowsOf(models, ({ from, name }) => line(`${from}: ${name}`));

function age(ms) {
	const minutes = Math.max(0, Math.round(ms / 60_000));
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}
/** The rows of /resume: [label, id], the newest first. */
export function sessionRows(sessions, now = Date.now()) {
	const newest = sessions.toSorted((a, b) => b.activity.touchedAt - a.activity.touchedAt);
	const rows = rowsOf(newest, ({ name, activity }) => `${line(name) || "(no name)"} · ${age(now - activity.touchedAt)}`);
	return rows.map(([label, { workspace }]) => [label, workspace]);
}

/** The rows with each of the words; only 1 row if the words are the whole of it. */
export function find(rows, words) {
	const text = words.toLowerCase();
	const whole = rows.filter(([label]) => label.toLowerCase() === text);
	if (whole.length > 0) return whole;
	return rows.filter(([label]) => text.split(/\s+/).every((word) => label.toLowerCase().includes(word)));
}

/** What deny.mjs has as "roam". A command or a key gets the words after the command. `ui()`: pi's dialogs. `later`: takes a notice for the next attach. `unconfirmed()`: a refusal while a text waits for Roam. `go(id)`: to another session. `before(id)`: where the branch ends before a prompt of pi, and its text. `gate.changing`: a change to another session goes on. `back`: texts for the editor. `summary`: see summary.mjs. */
export function actions({ link, agent, notice, ui, later, unconfirmed, go, before, gate, back, summary }) {
	const attempt = (what, does, may) => async (words = "") => {
		await agent.moving; // a command typed during a move is for the new branch
		if (!agent.connected) return notice(NO_LINK);
		if (!may()) return notice(`You cannot ${what}: you have no right to configure this session.`);
		try {
			await does(words);
		} catch (error) {
			if (agent.connected) notice(`Roam did not ${what}: ${error.message}`);
			else later(`The connection ended before Roam answered. Look if it did ${what}.`);
		}
	};
	const configure = (what, does, may = () => link.mayConfigure()) => {
		const act = attempt(what, does, may);
		return async (words) => (gate.changing ? notice(CHANGES) : act(words));
	};
	/** The value of the row that the user means; undefined after Esc or a notice. */
	const choose = async (what, rows, words) => {
		const found = find(rows, words);
		if (found.length === 0) return notice(`No ${what} has "${words}".`);
		if (words && found.length === 1) return found[0][1];
		const label = await agent.orOver(ui().select(`Select the ${what}`, found.map(([text]) => text))); // pi drops it at a loss
		return found.find(([text]) => text === label)?.[1];
	};
	const changeLevel = (does) =>
		configure("change the thinking level", async (words) => {
			await agent.modelKnown();
			if (agent.state.model.reasoning) await does(words);
			else notice("This model has no thinking levels.");
		});

	const selectModel = configure("change the model", async (words) => {
		const rows = modelRows(await agent.told(() => link.allModels(), "its models"));
		if (rows.length === 0) return notice("This Roam server does not show its models to you.");
		const info = await choose("model", rows, words);
		if (info) await agent.setModel(({ thinking }) => ({ provider: info.provider, model: info.model, thinking }));
	});
	const selectLevel = changeLevel(async (words) => {
		const thinking = await choose("thinking level", THINKING_LEVELS.map((level) => [level, level]), words);
		if (thinking) await agent.setModel((now) => ({ ...now, thinking }));
	});
	const nextLevel = changeLevel(async () => {
		const after = (level) => THINKING_LEVELS[(THINKING_LEVELS.indexOf(level) + 1) % THINKING_LEVELS.length];
		await agent.setModel((now) => ({ ...now, thinking: after(now.thinking) }));
	});
	const compact = configure("compact the conversation", (words) => agent.compact(words || undefined));
	const cancel = attempt("cancel the compaction", (task) => agent.cancelCompaction(task), () => true);
	const cancelSummary = attempt("cancel the summary", () => agent.orFail(summary.cancel()), () => true);
	/** Esc: true if it was for a compaction or a summary. */
	const interrupt = () => {
		const task = agent.compaction;
		const does = task !== undefined ? cancel : !agent.state.isStreaming && summary.open && cancelSummary;
		if (does) void does(task);
		return Boolean(does);
	};
	const rename = configure("rename this session", (words) => agent.orFail(link.rename(line(words))), () => link.mayRename());
	/** For a call that goes to another session. The run here goes on. */
	const leave = (does) => {
		const act = attempt("open another session", async (words) => {
			const why = unconfirmed();
			if (why) return notice(why);
			await does(words);
		}, () => true);
		// The gate closes in the step of the Enter. A text sent before that has no answer yet, so `unconfirmed` knows it.
		return async (words) => {
			if (gate.changing) return notice(CHANGES);
			Object.assign(gate, { changing: true, returned: 0 });
			await act(words).finally(() => (gate.changing = false));
		};
	};
	const resume = leave(async (words) => {
		const others = (await agent.inTime(link.sessions())).filter(({ workspace }) => workspace !== link.session);
		if (others.length === 0) return notice("There is no other session.");
		const id = await choose("session", sessionRows(others), words);
		if (id) await go(id);
	});
	/** Now, or after the next attach. */
	const tell = (text) => (agent.connected ? notice : later)(text);
	/** 1 call only: after an error, the session can be there (model/Fork.tla). Roam sends these 2 codes before it makes one. */
	const unknown = (command, error) => {
		if (["forbidden", "invalid"].includes(error.code)) throw error;
		tell(`Result of ${command} unknown. See /resume: an empty session can exist.`);
		return false;
	};
	/** To the session that `make` makes with the model and the folder of this one. True: it is on the screen. */
	const goToNew = async (command, make) => {
		const model = await agent.inTime(agent.choice());
		if (!model) return notice(`This session has no model. Use /model, then ${command}.`);
		const folder = await agent.inTime(link.folder());
		const made = await agent.inTime(make(model, folder)).catch((error) => unknown(command, error));
		if (made === undefined) return notice("You have no right to make a session here.");
		if (!made) return; // `unknown` told it
		try {
			await go(made.id);
		} catch (error) {
			return tell(`Roam made the session "${made.name}", but it did not open: ${error.message}. Go to it with /resume.`);
		}
		if (!folder) notice("The old session has no folder. This one works in a new empty folder.");
		return true;
	};
	const makeNew = leave(() => goToNew("/new", link.makeSession));
	/** pi's `runtime.fork`: up to the newest entry (/clone), or up to the prompt `piId`, which goes to the editor (/fork). */
	const fork = async (piId, { position } = {}) => {
		const result = { cancelled: true };
		await leave(async () => {
			if (!(await agent.told(link.hasFork)))
				return notice(`This server has no fork.${agent.hasTree ? " Use /tree for a branch in this session." : ""}`);
			const key = link.main();
			const newest = async () => ({ from: key, at: await agent.inTime(link.branch(key).newest()) });
			const [command, place] = position === "at" ? ["/clone", await newest()] : ["/fork", before(piId)];
			// Before the first prompt there is nothing to copy.
			const make = place.at ? (...own) => link.fork(place, ...own) : link.makeSession;
			if (!(await goToNew(command, make))) return;
			// Not in the result: pi sets the editor after this, and takes no text from /clone.
			back.unshift(place.text, ui().getEditorText());
			result.cancelled = false;
		})();
		return result;
	};
	return {
		...{ "/new": makeNew, "app.session.new": () => makeNew(), "/resume": resume, "app.session.resume": () => resume() },
		...{ fork, "app.interrupt": () => agent.stopsCommand(summary.open) || interrupt(), "app.message.dequeue": configure("take back messages", () => agent.takeBack(), () => true) },
		...{ "/compact": compact, "/name": (words) => (words ? rename(words) : notice(`Session name: ${link.name()}`)) },
		...{ "/model": selectModel, "app.model.select": () => selectModel() },
		...{ "/thinking": selectLevel, "app.thinking.cycle": () => nextLevel() },
	};
}
