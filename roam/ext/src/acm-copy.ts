// The entries for a copy of a session. Each entry gets a new id there, so the pins and the carried messages go as text.
import { byUser, type Entry, fold, KIND, type Message, splitOf, view } from "./acm-view.ts";

const COPY = "[acm copy] From the source session: its ids open other entries here. Search with a query.";
const ofTool = (message: Message) => message.role === "toolResult" && message.toolName.startsWith("acm_");

/** The message with COPY before its first text. */
function told(message: Message): Message {
	const content = message.content as readonly { type: string; text?: string }[];
	const at = content.findIndex(({ type }) => type === "text");
	const text = content[at]?.text;
	if (text === undefined || text.startsWith(COPY)) return message;
	return { ...message, content: content.with(at, { type: "text", text: `${COPY}\n${text}` }) } as Message;
}

/** `active`: the entries that the copy gets. `history`: all entries of the source until the same place. */
export function forCopy(active: readonly Entry[], history: readonly Entry[]): readonly Omit<Entry, "id">[] {
	if (!history.some(({ kind, model = [] }) => kind.startsWith(KIND) || model.some(ofTool))) return active;
	const mark = (entry: Entry): Entry => entry.model ? { ...entry, model: entry.model.map((message) => (entry.kind === `${KIND}slide` || ofTool(message) ? told(message) : message)) } : entry;
	const known = new Map(history.map((entry) => [entry.id, mark(entry)]));
	const state = fold(history);
	for (const [id, pin] of state.pins) pin.message = known.get(id)?.model?.[0];
	const lost = view([], state).filter(({ id }) => !active.some((entry) => entry.id === id));
	const copied = active.filter(({ kind }) => kind !== `${KIND}pin` && kind !== `${KIND}clear`).map(mark);
	if (lost.length === 0) return copied;
	// The text of an older copy has its roles already. The tag of Roam with the name of the person is not for a reader.
	const texts = lost.map(({ id = 0, message }) => splitOf(message).text.replace(/^\[\w+:\d+ (.*)\]\n(?:<sender [^>]*\/>\n?)?/, known.get(id)?.kind === `${KIND}kept` ? "" : "[$1]\n"));
	const message = byUser(texts.join("\n\n"), lost[lost.length - 1].message.timestamp, lost.flatMap(({ message }) => splitOf(message).images));
	return [{ kind: `${KIND}kept`, model: [message] }, ...copied];
}
