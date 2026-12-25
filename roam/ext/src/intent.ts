// intent: the model writes a short `i` in each tool call. The transcript keeps it for the screens; no tool gets it.
import { type Extension, wrapTool } from "@earendil-works/pi-roam/v1/worker";
import { safe } from "./user.ts";

type Tool = NonNullable<Extension["tools"]>[number];
type Schema = { readonly properties?: Record<string, unknown> };
/** Roam's own tools for the model, which are in no registry of the plugins. */
const ROAMS = ["read", "write", "edit", "bash", "codemode", "handoff", "reply"];

/** The arguments as the tool declares them. */
function without(args: unknown) {
	if (typeof args !== "object" || args === null || !("i" in args)) return args;
	const { i: _intent, ...rest } = args;
	return rest;
}

/** `tool` with the field, or as it is: no list of properties, or an own `i`. The field is optional, as Roam checks it. */
export function withIntent(tool: Tool): Tool {
	const schema = tool.parameters as Schema;
	if (!schema.properties || "i" in schema.properties) return tool;
	const properties = { i: { type: "string", description: "concise intent" }, ...schema.properties };
	return {
		...tool,
		parameters: { ...schema, properties },
		// Before each check, hook and run of the tool.
		prepareArguments: (args: unknown) => (tool.prepareArguments ? tool.prepareArguments(without(args)) : without(args)),
	};
}

/** `named` gives the extensions of all plugins, read before each request: a plugin can come and go. */
export function intent(name: string, named: () => Iterable<{ readonly value: Extension }>): Extension {
	const direct = () => [...named()].flatMap(({ value }) => (value.tools ?? []).filter((tool) => "direct" in tool));
	return {
		name,
		get wraps() {
			const names = new Set([...ROAMS, ...safe("intent", direct, []).map((tool) => tool.name)]);
			return [...names].map((tool) => wrapTool({ name: tool } as Tool, (base) => safe("intent", () => withIntent(base), base)));
		},
	};
}
