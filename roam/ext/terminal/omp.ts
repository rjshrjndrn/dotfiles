// The rows and the step list of the user's `omp` in the terminal: pi-roam-tui --extension <this file>. The tool `todo` runs on Roam.
import { type ExtensionAPI, sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
import { Box, Container, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { CallStore, compactRow } from "../../../pi/.pi/agent/omp-lib/compact-row.ts";
import { todoModule } from "../../../pi/.pi/agent/omp-lib/todo-module.ts";

export default function omp(pi: ExtensionAPI) {
	compactRows(pi);
	todoView(pi);
}

/** As in extensions/omp.ts, which does not export it. */
function compactRows(pi: ExtensionAPI) {
	const store = new CallStore();
	const ui = { Text, Container, Box, truncateToWidth, visibleWidth };
	const learn = (message: any) => {
		for (const id of store.ingest(message)) store.invalidators.get(id)?.();
	};
	pi.on("message_update", (event) => learn(event.message));
	pi.on("message_end", (event) => learn(event.message));
	pi.on("session_start", (_event, ctx) => {
		if (ctx.hasUI) ctx.ui.setHiddenThinkingLabel("");
		learn({ role: "session" }); // a run never spans sessions
		for (const entry of ctx.sessionManager.getEntries()) for (const message of sessionEntryToContextMessages(entry)) learn(message);
		for (const [id, redraw] of store.invalidators) store.group(id) ? redraw() : store.invalidators.delete(id);
	});
	pi.registerToolRenderer((toolName, next) => compactRow(toolName, next(), store, ui, true));
}

type Entry = { type: string; message?: any };

/** The results of `todo` in the order of their calls: the order of the entries is that of the ends. */
function inCallOrder(entries: Entry[]) {
	const calls = entries.flatMap(({ message }) => (message?.role === "assistant" ? message.content.map((part: any) => part.id) : []));
	const at = new Map(calls.map((id, index) => [id, index]));
	const results = entries.filter(({ message }) => message?.role === "toolResult" && message.toolName === "todo");
	return results.sort((a, b) => (at.get(a.message.toolCallId) ?? 0) - (at.get(b.message.toolCallId) ?? 0));
}

/** The user's widget. It reads the list again after each result, because its own tool does not run here. */
function todoView(pi: ExtensionAPI) {
	let rebuild = (_event: unknown, _ctx: unknown) => {};
	const read = (handler: typeof rebuild, event: unknown, { hasUI, ui, sessionManager }: any, more: Entry[] = []) => {
		const getBranch = () => inCallOrder([...sessionManager.getBranch(), ...more]);
		handler(event, { hasUI, ui, sessionManager: { getBranch } });
	};
	const on = (name: "session_tree", handler: typeof rebuild) => {
		if (name === "session_tree") rebuild = handler;
		pi.on(name, (event, ctx) => read(handler, event, ctx));
	};
	const registerCommand = pi.registerCommand.bind(pi);
	todoModule({ on, registerCommand, registerTool() {} } as never, { truncateToWidth, visibleWidth }, {});
	// The branch gets the message after this event.
	pi.on("message_end", (event, ctx) => {
		const { message } = event as { message: any };
		if (message.toolName === "todo") read(rebuild, event, ctx, [{ type: "message", message }]);
	});
}
