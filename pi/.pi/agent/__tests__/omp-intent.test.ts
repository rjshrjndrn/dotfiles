import { describe, it, expect } from "vitest";
import { injectIntent, extractIntent, skipTools, intentRenderer } from "../omp-lib/intent.ts";

/**
 * OMP intent module (port of oh-my-pi "intent tracing").
 *
 * - Before each provider request, every tool schema gets a required string
 *   field `i` ("concise intent") as its first property. The main model fills
 *   it in; no extra model call.
 * - Tools whose pi-side schema rejects unknown fields, or that already own
 *   an `i` field, are left alone (pi validates before tool_call can strip it).
 * - Before execution `i` is stripped; the tool sees its normal args.
 * - The TUI row shows the intent as a header above the tool's own render.
 */

const I = { type: "string", description: "concise intent" };

describe("injectIntent", () => {
	it("adds required i as first property to anthropic tools, keeps other keys", () => {
		const payload = {
			model: "m",
			tools: [
				{
					name: "Read",
					strict: true,
					cache_control: { type: "ephemeral" },
					input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
				},
			],
		};
		const out = injectIntent(payload, new Set()) as any;
		const t = out.tools[0];
		expect(Object.keys(t.input_schema.properties)).toEqual(["i", "path"]);
		expect(t.input_schema.properties.i).toEqual(I);
		expect(t.input_schema.required).toEqual(["path", "i"]);
		expect(t.strict).toBe(true);
		expect(t.cache_control).toEqual({ type: "ephemeral" });
		expect(out.model).toBe("m");
	});

	it("adds i to openai-completions tools (function.parameters)", () => {
		const payload = {
			tools: [{ type: "function", function: { name: "bash", parameters: { type: "object", properties: { command: { type: "string" } } } } }],
		};
		const p = (injectIntent(payload, new Set()) as any).tools[0].function.parameters;
		expect(Object.keys(p.properties)).toEqual(["i", "command"]);
		expect(p.required).toEqual(["i"]);
	});

	it("does not mutate the input payload", () => {
		const schema = { type: "object", properties: { a: { type: "string" } } };
		const payload = { tools: [{ name: "x", input_schema: schema }] };
		injectIntent(payload, new Set());
		expect(Object.keys(schema.properties)).toEqual(["a"]);
		expect((schema as any).required).toBeUndefined();
	});

	it("is deterministic (same input -> equal output, keeps prompt cache stable)", () => {
		const payload = { tools: [{ name: "x", input_schema: { type: "object", properties: {} } }] };
		expect(injectIntent(payload, new Set())).toEqual(injectIntent(payload, new Set()));
	});

	it("skips tools in the skip set, matching names without case", () => {
		const payload = { tools: [{ name: "Read", input_schema: { type: "object", properties: {} } }] };
		const t = (injectIntent(payload, new Set(["read"])) as any).tools[0];
		expect(t.input_schema.properties.i).toBeUndefined();
	});

	it("skips schemas that already define i or have no properties object", () => {
		const own = { name: "a", input_schema: { type: "object", properties: { i: { type: "number" } } } };
		const union = { name: "b", input_schema: { anyOf: [{ type: "object", properties: {} }] } };
		const out = (injectIntent({ tools: [own, union] }, new Set()) as any).tools;
		expect(out[0]).toEqual(own);
		expect(out[1]).toEqual(union);
	});

	it("returns the payload unchanged when it has no tools", () => {
		const payload = { messages: [] };
		expect(injectIntent(payload, new Set())).toBe(payload);
	});
});

describe("skipTools", () => {
	it("lists (lowercased) tools that reject unknown fields or own i", () => {
		const s = skipTools([
			{ name: "read", parameters: { type: "object", properties: {} } },
			{ name: "Strict_Tool", parameters: { type: "object", properties: {}, additionalProperties: false } },
			{ name: "owns_i", parameters: { type: "object", properties: { i: { type: "string" } } } },
		]);
		expect([...s].sort()).toEqual(["owns_i", "strict_tool"]);
	});
});

describe("extractIntent", () => {
	it("strips i, trims it and drops trailing periods", () => {
		expect(extractIntent({ i: "  Read the config.. ", path: "a" })).toEqual({ intent: "Read the config", args: { path: "a" } });
	});

	it("gives no intent for empty or non-string i, still strips it", () => {
		expect(extractIntent({ i: " . ", x: 1 })).toEqual({ intent: undefined, args: { x: 1 } });
		expect(extractIntent({ i: 5, x: 1 })).toEqual({ intent: undefined, args: { x: 1 } });
	});

	it("handles missing args", () => {
		expect(extractIntent(undefined)).toEqual({ intent: undefined, args: {} });
	});
});

describe("intentRenderer", () => {
	class Text {
		constructor(public text: string) {}
		setText(t: string) { this.text = t; }
	}
	class Container {
		children: unknown[] = [];
		addChild(c: unknown) { this.children.push(c); }
	}
	const ui = { Text, Container } as any;
	const theme = { fg: (_c: string, s: string) => s, bold: (s: string) => s } as any;
	const ctx = (state: object, lastComponent?: unknown) => ({ state, lastComponent, args: {} }) as any;

	it("puts the intent header above the inner render; inner sees args without i", () => {
		let seen: any;
		const def = { renderCall: (args: any) => { seen = args; return new Text(`bash ${args.command}`); } };
		const out = intentRenderer("bash", def, ui)!.renderCall!({ i: "List files", command: "ls" }, theme, ctx({})) as any;
		expect(seen).toEqual({ command: "ls" });
		expect(out.children.map((c: any) => c.text)).toEqual(["List files", "bash ls"]);
	});

	it("returns the inner render alone when there is no intent", () => {
		const inner = new Text("x");
		const def = { renderCall: () => inner };
		expect(intentRenderer("bash", def, ui)!.renderCall!({ command: "ls" }, theme, ctx({}))).toBe(inner);
	});

	it("gives the inner renderer its own last component, not the wrapper", () => {
		const lasts: unknown[] = [];
		const def = { renderCall: (_a: any, _t: any, c: any) => { lasts.push(c.lastComponent); return new Text("x"); } };
		const r = intentRenderer("t", def, ui)!.renderCall!;
		const state = {};
		const first = r({ i: "go" }, theme, ctx(state));
		r({ i: "go" }, theme, ctx(state, first));
		expect(lasts[0]).toBeUndefined();
		expect(lasts[1]).toBeInstanceOf(Text);
		expect(lasts[1]).not.toBe(first);
	});

	it("does not touch the shared state object", () => {
		const state = {};
		intentRenderer("t", { renderCall: () => new Text("x") }, ui)!.renderCall!({ i: "go" }, theme, ctx(state));
		expect(Object.keys(state)).toEqual([]);
	});

	it("keeps other definition slots (renderResult, label)", () => {
		const renderResult = () => new Text("r");
		const out = intentRenderer("t", { label: "T", renderCall: () => new Text("x"), renderResult }, ui) as any;
		expect(out.renderResult).toBe(renderResult);
		expect(out.label).toBe("T");
	});

	it("leaves self-shell tools (edit) unchanged", () => {
		const def = { renderShell: "self", renderCall: () => new Text("x") };
		expect(intentRenderer("edit", def, ui)).toBe(def);
	});

	it("leaves built-ins without renderCall unchanged (HTML export draws them natively)", () => {
		expect(intentRenderer("read", undefined, ui)).toBeUndefined();
		const def = { label: "Read" };
		expect(intentRenderer("read", def, ui)).toBe(def);
	});

	it("renders a fallback (name + args without i) for other tools without renderCall", () => {
		const out = intentRenderer("acm_status", undefined, ui)!.renderCall!({ i: "Check context", x: 1 }, theme, ctx({})) as any;
		expect(out.children.map((c: any) => c.text)).toEqual(["Check context", 'acm_status {"x":1}']);
	});
});
