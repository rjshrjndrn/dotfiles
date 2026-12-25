// The rows and the step list of the user's `omp` in the terminal: pi-roam-tui --extension <this file>. The tool `todo` runs on Roam.
import { type ExtensionAPI, sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
import { Box, Container, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { CallStore, compactRow } from "../../../pi/.pi/agent/omp-lib/compact-row.ts";
import { todoModule } from "../../../pi/.pi/agent/omp-lib/todo-module.ts";

export default function omp(pi: ExtensionAPI) {
	compactRows(pi);
	todoView(pi);
}

/** A copy: extensions/omp.ts does not export it. Only the last line differs, because the tools of Roam are not known here. */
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
		for (const e of ctx.sessionManager.getEntries() as any[]) for (const m of sessionEntryToContextMessages(e)) learn(m);
		for (const [id, redraw] of store.invalidators) store.group(id) ? redraw() : store.invalidators.delete(id);
	});
	pi.registerToolRenderer((toolName, next) => compactRow(toolName, next(), store, ui, true));
}

/** The user's widget. It reads the list again after each result, because its own tool does not run here. */
function todoView(pi: ExtensionAPI) {
	let rebuild = (_event: unknown, _ctx: object) => {};
	const on = (name: "session_tree", handler: typeof rebuild) => {
		if (name === "session_tree") rebuild = handler;
		pi.on(name, handler);
	};
	const registerCommand = pi.registerCommand.bind(pi);
	todoModule({ on, registerCommand, registerTool() {} } as never, { truncateToWidth, visibleWidth }, {});
	pi.on("message_end", (event, { sessionManager }) => {
		const message = event.message as { toolName?: string };
		// The branch gets the message after this event.
		const getBranch = () => [...sessionManager.getBranch(), { type: "message", message }];
		if (message.toolName === "todo") rebuild(event, { sessionManager: { getBranch } });
	});
}
