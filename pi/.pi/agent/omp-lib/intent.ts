// OMP intent module: port of oh-my-pi "intent tracing" (packages/agent/src/agent-loop.ts).
// The model writes a short `i` field in each tool call; pi strips it and shows it as the row header.

const FIELD = "i";
const INTENT_PROP = { type: "string", description: "concise intent" };

type Schema = { properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown };

/** Tools (lowercased names) pi would reject `i` for, or that own an `i` field already. */
export function skipTools(tools: { name: string; parameters?: unknown }[]): Set<string> {
	const skip = new Set<string>();
	for (const t of tools) {
		const p = t.parameters as Schema | undefined;
		if (p?.additionalProperties === false || (p?.properties && FIELD in p.properties)) skip.add(t.name.toLowerCase());
	}
	return skip;
}

function withIntent(schema: Schema): Schema {
	return {
		...schema,
		properties: { [FIELD]: INTENT_PROP, ...schema.properties },
		required: [...(schema.required ?? []), FIELD],
	};
}

const injectable = (s: Schema | undefined): s is Schema =>
	!!s && typeof s.properties === "object" && s.properties !== null && !(FIELD in s.properties);

/** Add a required `i` as first property to each tool schema (anthropic + openai-completions shapes). */
export function injectIntent(payload: any, skip: Set<string>): any {
	if (!Array.isArray(payload?.tools)) return payload;
	return {
		...payload,
		tools: payload.tools.map((t: any) => {
			const name = String(t?.name ?? t?.function?.name ?? "").toLowerCase();
			if (skip.has(name)) return t;
			if (injectable(t?.input_schema)) return { ...t, input_schema: withIntent(t.input_schema) };
			if (injectable(t?.function?.parameters))
				return { ...t, function: { ...t.function, parameters: withIntent(t.function.parameters) } };
			return t;
		}),
	};
}

/** Split the intent (trimmed, trailing periods dropped) from the args the tool reads. */
export function extractIntent(args: Record<string, unknown> | undefined): { intent?: string; args: Record<string, unknown> } {
	const { [FIELD]: raw, ...rest } = args ?? {};
	const intent = typeof raw === "string" ? raw.trim().replace(/[.\s]+$/, "") : "";
	return { intent: intent || undefined, args: rest };
}

type UI = { Text: new (text: string, x: number, y: number) => any; Container: new () => any };

/** Wrap a tool definition's renderCall: intent header above the tool's own render. */
export function intentRenderer(def: any, ui: UI): any {
	if (!def?.renderCall) return def; // HTML export draws built-ins natively
	const inners = new WeakMap<object, unknown>(); // keyed by row state; state is shared with the tool's renderers
	return {
		...def,
		renderCall(rawArgs: any, theme: any, context: any) {
			const { intent, args } = extractIntent(rawArgs);
			const inner = def.renderCall(args, theme, { ...context, args, lastComponent: inners.get(context.state) });
			inners.set(context.state, inner);
			if (!intent) return inner;
			const box = new ui.Container();
			box.addChild(new ui.Text(theme.fg("accent", intent), 0, 0));
			box.addChild(inner);
			return box;
		},
	};
}

/** Working-line text: the intent of the newest call still running; the last one stays until clear(). */
export class IntentTracker {
	#running = new Map<string, string>();
	#last: string | undefined;

	set(id: string, raw: unknown): string | undefined {
		const { intent } = extractIntent({ i: raw });
		if (intent) this.#running.set(id, intent); // Map.set keeps insertion order for known ids
		return this.current();
	}

	end(id: string): string | undefined {
		this.#running.delete(id);
		return this.current();
	}

	clear(): void {
		this.#running.clear();
		this.#last = undefined;
	}

	current(): string | undefined {
		const newest = [...this.#running.values()].pop();
		if (newest !== undefined) this.#last = newest;
		return this.#last;
	}
}
