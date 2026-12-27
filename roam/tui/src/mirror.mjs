// Roam entries -> pi messages. Pure: no I/O, no pi, no socket.
import { inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { ChatEntry } from "@earendil-works/pi-roam/v1/sessions";
import { createRequire } from "node:module";
import { SUMMARY } from "../../tree/contract.ts";

// Not `import`: the user's folder has no "type" in its package.json, and Node then writes a warning at each start.
const { extractNext } = createRequire(import.meta.url)("../../../pi/.pi/agent/omp-lib/prediction.ts");

// Text of a session comes from other people and agents. pi's components send control sequences on to the terminal,
// so they go here: whole strings (OSC, DCS, APC, PM, SOS), then CSI, then each control left. Newline and tab stay.
// U+202A to U+202E and U+2066 to U+2069 change the order of the letters on the screen; U+2028 and U+2029 break a line.
const STRINGS = /(?:\x1b[\]P_^X]|[\x90\x98\x9d-\x9f])[^\x07\x1b\x80-\x9f]*(?:\x07|\x1b\\|\x9c)/g;
const CSI = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const CONTROLS = /[\0-\x08\x0b-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g;
export const clean = (text) => text.replace(STRINGS, "").replace(CSI, "").replace(CONTROLS, "");

/** Clean text on 1 line. */
export const line = (text) => clean(text).replace(/\s+/g, " ").trim();
/** For a notice: 1 line, 80 characters at most. */
export function short(text) {
	const all = Array.from(new Intl.Segmenter().segment(line(text)), (part) => part.segment);
	return all.length > 80 ? `${all.slice(0, 79).join("")}…` : all.join("");
}

/** A copy of a JSON value with each string and key clean. */
export function cleanDeep(value) {
	if (typeof value === "string") return clean(value);
	if (Array.isArray(value)) return value.map(cleanDeep);
	if (value === null || typeof value !== "object") return value;
	return Object.fromEntries(Object.entries(value).map(([key, v]) => [clean(key), cleanDeep(v)]));
}

/** Roam sends an image as a reference, not as bytes, and pi cannot draw that. */
const part = (p) => (p.type === "image" ? { type: "text", text: "[image: see the web page]" } : p);

/** An answer in 2 parts: the message without the `<next>` line at its end, and the text of that line. See ext/src/prediction.ts. */
function answer(message) {
	const at = message.role === "assistant" ? message.content.findLastIndex((p) => p.type === "text") : -1;
	if (at === -1) return { message };
	const { clean: text, next } = extractNext(message.content[at].text);
	return { message: { ...message, content: message.content.with(at, { ...message.content[at], text }) }, next };
}
/** The likely next message of the user that this entry has. Never a `!command` or a `/command`: Tab and Enter would run what the model wrote. */
export function nextOf({ model: [message] = [] }) {
	const next = message && answer(cleanDeep(message)).next;
	return /^[!/]/.test(next) ? undefined : next;
}

/** The entry of a `!command`: see ext/src/shell.ts. */
export const isCommand = (entry) => entry?.kind === "roamtui.ext.shell";

/** For the live screen: pi draws its own kinds of message of a command and a "branchSummary" only from the history. */
export function drawn(message) {
	// runtime.mjs has the look of pi for this one.
	if (message.role === "branchSummary") return { role: "custom", customType: "branch", content: message.summary, display: true, timestamp: message.timestamp };
	if (message.role !== "bashExecution") return message;
	const { command, output, cancelled, exitCode, excludeFromContext, timestamp } = message;
	const end = cancelled ? "\n(cancelled)" : exitCode ? `\n(exit ${exitCode})` : "";
	const content = `\`\`\`\`\n${excludeFromContext ? "!!" : "!"}${command}\n${output}${end}\n\`\`\`\``;
	return { role: "custom", customType: "command", content, display: true, timestamp };
}

/** The pi messages of one Roam entry: none for a kind without a message that pi draws. */
export function messagesOf(entry) {
	// Roam gives the summary for the model as a user message. pi draws its own kind of summary only at a start, not live.
	if (entry.kind === "pi.compaction") return [];
	if (ChatEntry.is(entry)) {
		const { author, said, sentAt } = entry.data;
		return [{ role: "custom", customType: "chat", content: clean(`${author.name}: ${said}`), display: true, timestamp: sentAt }];
	}
	if (entry.kind === SUMMARY) {
		const { summary, usage } = entry.data;
		return [{ role: "branchSummary", summary: clean(summary), usage, timestamp: entry.model[0].timestamp }];
	}
	if (isCommand(entry)) return [cleanDeep({ role: "bashExecution", ...entry.data, timestamp: entry.data.at, excludeFromContext: !entry.model })];
	const out = [];
	const by = entry.data && inputAuthor(entry); // a plugin can write such an entry without data
	for (const message of entry.model ?? []) {
		if (!["user", "assistant", "toolResult"].includes(message.role)) continue;
		let content = typeof message.content === "string" ? [{ type: "text", text: message.content }] : (message.content ?? []);
		if (message.role === "user" && by) content = saidParts(content, entry);
		const shown = answer(cleanDeep({ ...message, content: content.map(part) })).message;
		// pi puts such a text in the editor (Up, /fork, /tree), and an agent of another session can write it. It must not be a `!command` there.
		if (message.role === "user" && shown.content.find((p) => p.text?.trim())?.text.trim().startsWith("!")) shown.content.unshift({ type: "text", text: "message: " });
		if (by?.kind === "person") shown.person = true; // pi puts each user message in the history of Up, also that of a plugin or an agent
		out.push(shown);
	}
	return out;
}

/**
 * How many of `entries` are history. If the newest answer waits for a tool, it stays for the pump with all after it:
 * pi forgets the tool rows of the history when a run starts, and the result would not show.
 */
export function historyEnd(entries) {
	const at = entries.findLastIndex((e) => e.model?.some((m) => m.role === "assistant"));
	if (at === -1) return entries.length;
	const messages = entries.slice(at).flatMap((e) => e.model ?? []);
	const done = new Set(messages.filter((m) => m.role === "toolResult").map((m) => m.toolCallId));
	const calls = messages.filter((m) => m.role === "assistant").flatMap((m) => m.content ?? []);
	return calls.some((c) => c.type === "toolCall" && !done.has(c.id)) ? at : entries.length;
}
