// /sec command arguments, and the tool_result backstop for tools other than bash.

import { isValidName } from "./names.ts";
import { redactDeep, type Entry } from "./redact.ts";

export type SecArgs =
	| { kind: "list" }
	| { kind: "add"; name: string }
	| { kind: "del"; name: string }
	| { kind: "error"; message: string };

const BAD_NAME = "Use a name like GH_TOKEN: letters, 0-9 and _, start with a letter.";
const NO_VALUE = "Type only the name. The masked prompt asks for the value.";

export function parseSecArgs(args: string): SecArgs {
	const words = args.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return { kind: "list" };
	const del = words[0] === "-d";
	const rest = del ? words.slice(1) : words;
	const name = rest[0]?.toUpperCase(); // mykey and MYKEY are the same secret
	if (!name || !isValidName(name)) return { kind: "error", message: BAD_NAME };
	if (rest.length > 1) return { kind: "error", message: NO_VALUE };
	return { kind: del ? "del" : "add", name };
}

type Result = { content?: unknown; details?: unknown; structuredContent?: unknown };

/** A redacted copy of the result fields, or undefined when no secret shows. */
export function backstopPatch(result: Result, entries: Entry[]): Result | undefined {
	if (entries.length === 0) return undefined;
	const fields = { content: result.content, details: result.details, structuredContent: result.structuredContent };
	const red = redactDeep(fields, entries);
	if (JSON.stringify(red) === JSON.stringify(fields)) return undefined;
	const patch: Result = {};
	for (const k of Object.keys(fields) as (keyof Result)[]) if (fields[k] !== undefined) patch[k] = red[k];
	return patch;
}
