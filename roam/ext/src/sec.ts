// sec: a secret of the person goes only into the environment of a `bash` command that names it. ../model/Sec.tla has the rules.
import { execFileSync } from "node:child_process";
import { type Context, invalid, PluginError, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { defineDoc, type Extension, hook, type ToolExecutionApi, type ToolExecutionResult, ToolTask, wrapTool } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Names from "../../../pi/.pi/agent/sec-lib/names.ts";
import type * as Redact from "../../../pi/.pi/agent/sec-lib/redact.ts";
import type * as Spawn from "../../../pi/.pi/agent/sec-lib/spawn.ts";
import { tooLong } from "../contract.ts";
import { extPlugin } from "../plugin.ts";
import { library, tell } from "./user.ts";

type Tool = NonNullable<Extension["tools"]>[number];
type Exec = NonNullable<ToolExecutionApi["env"]>["exec"];
type Registry<T> = Parameters<typeof until<T>>[0];

/** The files of the user's `sec`. They load only while the plugin starts. */
export type Lib = typeof Names & typeof Redact & typeof Spawn;
const load = (): Lib => Object.assign({}, ...["names", "redact", "spawn"].map((file) => library(`sec-lib/${file}.ts`)));

/**
 * One for the process, because Roam can load the plugin again. `every`: each value of this worker life, also a replaced
 * one. `raw`: how many commands run without the cleaner. No `lib`: the port did not start.
 */
type Memory = { held: Map<string, string>; every: Redact.Entry[]; raw: number; lib?: Lib };
const KEY = Symbol.for("roamtui.ext.sec");
export function memory() {
	const shared = globalThis as { [KEY]?: Memory };
	shared[KEY] ??= { held: new Map(), every: [], raw: 0 };
	return shared[KEY];
}

/** The names, in the store of the session: the same for each branch and subagent. The model does not read it. */
const Stored = defineDoc<{ names: string[] }>({
	kind: extPlugin.id("secrets"),
	version: 1,
	scope: "session",
	initial: () => ({ names: [] }),
	checkpointWhen: () => true,
});

const NOTE = extPlugin.id("secret");
type Tx = Parameters<Parameters<ToolExecutionApi["commit"]>[0]>[0];
type Page<T> = { items: readonly T[]; next?: unknown };
/**
 * The names of the session, and those in a note in one of its conversations: a copy of a session has only the notes, and
 * after `/cc -d` the model can still read one. The notes are on the main conversation, but a subagent has its own.
 */
type Store = Pick<ToolExecutionApi, "commit" | "snapshot">;
async function namesOf(api: Store, context: Context) {
	async function* all<T>(scan: (tx: Tx, cursor: never) => Promise<Page<T>>) {
		let cursor: unknown;
		do {
			const page: Page<T> = await api.commit((tx) => scan(tx, cursor as never), context);
			yield* page.items;
			cursor = page.next;
		} while (cursor);
	}
	const names = new Set((await api.snapshot(Stored, context))?.names);
	for await (const { id } of all((tx, cursor) => tx.scanConversations({}, 100, cursor)))
		for await (const { kind, data } of all((tx, cursor) => tx.scanEntries({ conversationId: id }, 100, cursor)))
			if (kind === NOTE) names.add((data as { name: string }).name);
	return names;
}

/** What Roam does with the output of a command: its `sanitizeOutput` has no public name. A test compares them. */
const ESCAPES = /\x1b[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\x1b[\x20-\x2f]*[\x30-\x7e]/g;
export const plain = (text: string) => text.replace(ESCAPES, "").replace(/[\x00-\x08\x0b-\x1f\ufff9-\ufffb]/g, "");

type Reading = { text: string; at: (index: number) => number };
/**
 * The text, and the text after 1 and 2 URL decodes of its ASCII characters: each program encodes another set of `+/=~`.
 * `at`: the place in the text itself. A code without its end, at the end of the text, is not in the decoded ones.
 */
function readings(text: string): Reading[] {
	const all: Reading[] = [{ text, at: (index) => index }];
	for (let { text, at } = all[0]; all.length < 3 && text.includes("%"); { text, at } = all[all.length - 1]) {
		const end = text.length - (/%[0-7]?$/.exec(text)?.[0].length ?? 0);
		const places: number[] = [];
		let decoded = "";
		for (let index = 0; index < end; ) {
			const code = text[index] === "%" && /^[0-7][0-9a-f]$/i.test(text.slice(index + 1, index + 3));
			places.push(at(index));
			decoded += code ? String.fromCharCode(Number.parseInt(text.slice(index + 1, index + 3), 16)) : text[index];
			index += code ? 3 : 1;
		}
		places.push(at(end));
		all.push({ text: decoded, at: (index) => places[index] });
	}
	return all;
}

const LETTERS: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };
const unescaped = (codes: RegExp) => (text: string) =>
	text.replace(codes, (_, letter: string, hex?: string) => (hex ? String.fromCharCode(Number.parseInt(hex, 16)) : (LETTERS[letter] ?? letter))).toWellFormed();
/** Bytes that are no UTF-8 give U+FFFD, not an error. */
const unquoted = (text: string) => text.replace(/(?:%[0-9a-f]{2})+/gi, (codes) => Buffer.from(codes.replaceAll("%", ""), "hex").toString());
const DECODERS = [
	unescaped(/\\(u([0-9a-fA-F]{4})|[ntrbf"\\/])/g), // JSON
	unescaped(/\\(u([0-9a-fA-F]{4})|[ntrbf"\\])/g), // `printf %b` does not change `\/`
	unquoted,
	(text: string) => unquoted(text.replaceAll("+", " ")),
];
/** What a program can make of a coded value (a key with `\n`, a URL with `%40`) in 1 or 2 decodes. No text that is short, thus usual. */
function decoded(value: string) {
	const all = new Set([value]);
	for (const _ of [1, 2]) for (const text of [...all]) for (const decode of DECODERS) all.add(decode(text));
	return [...all].slice(1).filter((text) => plain(text).trim().length >= 8);
}

/**
 * What hides these values: each value, also without what Roam removes from output and without spaces at its ends, and
 * each part of plain characters: `set -x`, `echo $SEC_X` or HTML change only the others. The same for its decoded text.
 */
function makeHider(lib: Lib, entries: readonly Redact.Entry[]) {
	const texts = (value: string) => [value, ...decoded(value)].flatMap((text) => [text, plain(text).trim()]).flatMap((text) => [text, ...lib.pieces(text)]);
	const found = lib.matcher(entries.flatMap(({ name, value }) => [...new Set(texts(value))].map((text) => ({ name, value: text }))));
	const forms = [...(found?.nameOf.keys() ?? [])];
	const starts = new Set(forms.map((form) => form.slice(0, lib.MIN_FORM)));
	/** `starts` is only for speed. */
	const canStart = (text: string) => (text.length < lib.MIN_FORM || starts.has(text.slice(0, lib.MIN_FORM))) && forms.some((form) => form.length > text.length && form.startsWith(text));
	/** Where the values are in the text, in order. 2 that overlap are 1. */
	const spans = (text: string) => {
		const made: { from: number; to: number; name?: string }[] = [];
		if (!found) return made;
		const all = readings(text).flatMap(({ text, at }) => [...text.matchAll(found.re)].map(({ index, 0: form }) => ({ from: at(index), to: at(index + form.length), name: found.nameOf.get(form) })));
		for (const span of all.sort((a, b) => a.from - b.from || b.to - a.to)) {
			const last = made.at(-1);
			if (last && span.from < last.to) last.to = Math.max(last.to, span.to);
			else made.push(span);
		}
		return made;
	};
	return {
		redact(text: string) {
			let [out, end] = ["", 0];
			for (const { from, to, name } of spans(text)) {
				out += `${text.slice(end, from)}[sec:${name}]`;
				end = to;
			}
			return out + text.slice(end);
		},
		/** The first place from which the end of the text can be the start of a value. It is not in a value. */
		waits(text: string) {
			if (!found) return text.length;
			const places = readings(text).map(({ text, at }) => {
				let index = Math.max(0, text.length - found.maxLen + 1);
				while (index < text.length && !canStart(text.slice(index))) index++;
				return at(index);
			});
			const cut = Math.min(...places);
			return Math.max(cut, ...spans(text).filter(({ from }) => from < cut).map(({ to }) => to));
		},
	};
}

const made = new WeakMap<readonly Redact.Entry[], { size: number; hider: ReturnType<typeof makeHider> }>();
/** A matcher is slow to make, and `every` only grows: once for each size of these entries. */
function hiderOf(lib: Lib, entries: readonly Redact.Entry[]) {
	const last = made.get(entries);
	if (last?.size === entries.length) return last.hider;
	const hider = makeHider(lib, entries);
	made.set(entries, { size: entries.length, hider });
	return hider;
}

// An escape sequence without its end, at the end of a chunk.
const OPEN = /\x1b(?:[\]PX^_][^\x07\x1b]{0,4096}\x1b?|\[[\x30-\x3f]*[\x20-\x2f]*|[\x20-\x2f]*)$/;

/**
 * Cleans output in chunks. Roam removes escape sequences later, and that can join a value again: thus they go first.
 * sec-lib/stream.ts does the same, but Node cannot load it here (a parameter property of TypeScript).
 */
export function cleaner(lib: Lib, entries: () => readonly Redact.Entry[]) {
	let open = "";
	let kept = "";
	return {
		push(text: string) {
			const { redact, waits } = hiderOf(lib, entries());
			const all = open + text;
			open = OPEN.exec(all)?.[0] ?? "";
			kept += plain(all.slice(0, all.length - open.length));
			const cut = waits(kept);
			const out = redact(kept.slice(0, cut));
			kept = kept.slice(cut);
			return out;
		},
		end: () => hiderOf(lib, entries()).redact(kept + plain(open)),
	};
}

/** The clean result, or undefined if it has no value. An error here must not show the result, and its text can have the value. */
export function cleanResult(lib: Lib, result: ToolExecutionResult, entries: readonly Redact.Entry[]): ToolExecutionResult | undefined {
	if (entries.length === 0) return undefined;
	try {
		const { redact } = hiderOf(lib, entries);
		const clean = (part: unknown): unknown => {
			if (typeof part === "string") return redact(part);
			if (Array.isArray(part)) return part.map(clean);
			if (typeof part !== "object" || part === null) return part;
			return Object.fromEntries(Object.entries(part).map(([key, value]) => [redact(key), clean(value)]));
		};
		const made = clean(result);
		return JSON.stringify(made) === JSON.stringify(result) ? undefined : (made as ToolExecutionResult);
	} catch {
		tell("sec", "a result cannot be cleaned");
		return { isError: true, output: [{ type: "text", text: "This result cannot be cleaned of secrets, so it is not shown." }] };
	}
}

/** For the text of a `!command`, and for a port that shortens text: after its cut, the hook of `sec` does not know the rest of a value. */
export function withoutSecrets(text: string) {
	const { lib, every } = memory();
	return lib && every.length > 0 ? hiderOf(lib, every).redact(text) : text;
}

/** `text` without secrets, or only its start: more than `size` characters. The cost follows `size`. No part of a value is at the end. */
export function cleanStart(text: string, size: number) {
	const { lib, every } = memory();
	if (!lib || every.length === 0) return text;
	const { redact, waits } = hiderOf(lib, every);
	for (let end = 2 * size; end < text.length; end *= 2) {
		const start = text.slice(0, end);
		const clean = redact(start.slice(0, waits(start)));
		if (clean.length > size) return clean;
	}
	return redact(text);
}

/** `exec` with the values that the command names, and with clean output. No file of the whole output: it is not clean. */
const cleanExec = (lib: Lib, exec: Exec, held: Redact.Entry[]): Exec => async (command, options, context) => {
	const { spill: _spill, window: _window, onOutput, ...rest } = options ?? {};
	const clean = cleaner(lib, () => memory().every);
	const send = (text: string) => void (text && onOutput?.(text, context, { stream: "stdout" }));
	const { command: own, env } = lib.secSpawn({ command: command as string, cwd: "", env: rest.env ?? {} }, held);
	try {
		return await exec(own, { ...rest, env: env as Record<string, string>, onOutput: (text) => send(clean.push(text)) }, context);
	} finally {
		send(clean.end());
	}
};

/** It fails for a command that names a secret whose value is lost. */
async function checkNames(lib: Lib, command: string, store: Store, context: Context) {
	const { held, every } = memory();
	// `every` comes last, after the wait: a value can come and go during the read.
	const names = command.includes("SEC_") ? [...(await namesOf(store, context)), ...every.map((entry) => entry.name)] : [];
	const [lost] = lib.referencedNames(command, names).filter((used) => !held.has(used));
	if (lost) throw new PluginError(extPlugin.id("lost"), `secret ${lost} lost: /cc ${lost}`);
}
const entriesOf = (held: Memory["held"]) => [...held].map(([name, value]) => ({ name, value }));

const OFF = "The secrets do not work here: see the log of the worker.";
const isNamed = (command: string) => /\bSEC_[A-Z]/.test(command);
/** `exec` for a command of the person, with the same rules as `bash`. */
export async function personExec(command: string, exec: Exec, store: Store, context: Context) {
	const { lib, held } = memory();
	if (!lib && isNamed(command)) throw new PluginError(extPlugin.id("off"), OFF);
	if (!lib) return exec;
	await checkNames(lib, command, store, context);
	return cleanExec(lib, exec, entriesOf(held));
}

export function sec(name: string, lib = load()): Extension {
	const bash = wrapTool({ name: "bash" } as Tool, (base) => ({
		...base,
		execute: async (args: { command: string }, api: ToolExecutionApi, context: Context) => {
			const { held, every } = memory();
			await checkNames(lib, args.command, api, context);
			if (every.length === 0 || !api.env) {
				memory().raw++;
				return base.execute(args as never, api as never, context).finally(() => memory().raw--);
			}
			const exec = cleanExec(lib, api.env.exec.bind(api.env), entriesOf(held));
			const env = new Proxy(api.env, {
				get(target, key) {
					const value = key === "exec" ? exec : target[key as keyof typeof target];
					return typeof value === "function" && key !== "exec" ? value.bind(target) : value;
				},
			});
			return base.execute(args as never, { ...api, env } as never, context);
		},
	}));
	memory().lib = lib;
	return { name, wraps: [bash], hooks: [hook(ToolTask, { afterTool: (_call, result) => cleanResult(lib, result, memory().every) })] };
}

/** In place of a port that did not start: no command with a secret runs. */
export function secIsOff(name: string): Extension {
	memory().lib = undefined;
	const refuse = (base: Tool): Tool => ({
		...base,
		execute: (args: { command: string }, api: never, context: Context) => {
			if (isNamed(args.command)) throw new Error(OFF);
			return base.execute(args as never, api, context);
		},
	});
	return { name, wraps: [wrapTool({ name: "bash" } as Tool, refuse as never)] };
}

const note = (name: string) =>
	`Secret ${name} is in memory. In bash, use \`"$SEC_${name}"\`. It exists only in a command that names it. ` +
	`As a file: \`<(printf %s "$SEC_${name}")\`. Output shows it as \`[sec:${name}]\`. Do not print it or write it to files.`;

/** A crash dump has the memory of the process. The limit stays, thus 1 time is sufficient. */
function noCrashDump() {
	try {
		execFileSync("prlimit", ["--pid", String(process.pid), "--core=0:0"], { stdio: "ignore" });
	} catch {
		tell("sec", "no prlimit: a crash dump can have the secrets");
	}
}

/** The open session of this worker, for a call of a person. */
export const opener = (harness: Registry<OpenHarness | undefined>, settings: Registry<SessionSettings | null | undefined>) => async (context: Context) => {
	const found = await until(harness, (value) => value !== undefined, context);
	const now = await until(settings, (value) => value?.known === true, context);
	if (!found || !now?.known) throw new PluginError(extPlugin.id("busy"), "The session ends.");
	return { found, durable: found.durable, main: conversationId(now.main) };
};

/** What `/cc` calls. No error here has the value. */
export function secrets(open: ReturnType<typeof opener>) {
	return {
		put: async ({ name, value }: Redact.Entry, context: Context) => {
			const { held, every, raw, lib } = memory();
			if (!lib) throw new PluginError(extPlugin.id("off"), OFF);
			if (!lib.isValidName(name)) throw invalid("args", "Use a name like GH_TOKEN: letters, 0-9 and _, start with a letter.");
			const long = tooLong(value);
			if (long) throw invalid("args", long);
			if (value.includes("\0")) throw invalid("args", "This value has a NUL character. No command can get it.");
			const text = plain(value).trim();
			if (text.length < lib.MIN_FORM) throw invalid("args", `This value is too short to hide. Use ${lib.MIN_FORM} characters or more.`);
			const test = cleanResult(lib, { output: [{ type: "text", text }] }, [...every, { name, value }]);
			const safe = /^\{"output":\[\{"type":"text","text":"\[sec:\w+\]"\}\]\}$/.test(JSON.stringify(test ?? ""));
			if (!safe) throw invalid("args", "This value cannot be hidden: it has characters that are not text.");
			if (raw > 0) throw new PluginError(extPlugin.id("busy"), "A command runs. Give the secret when it ends.");
			if (every.length === 0) noCrashDump();
			every.push({ name, value });
			const { durable, main } = await open(context);
			await durable.commit(async (tx) => {
				const doc = await tx.doc(Stored);
				if (!doc.names.includes(name)) doc.names.push(name);
			}, context);
			held.set(name, value); // after its name is stored: a stop here loses the value, not the name
			const model = [{ role: "user" as const, content: [{ type: "text" as const, text: note(name) }], timestamp: Date.now() }];
			await (await durable.conversation(main, context))?.submit({ type: "write", entry: { kind: NOTE, data: { name }, model } }, context);
			return { length: value.length, open: value.length - lib.pieces(value).join("").length };
		},
		remove: async ({ name }: { name: string }, context: Context) => {
			memory().held.delete(name);
			const { durable } = await open(context);
			return durable.commit(async (tx) => {
				const doc = await tx.doc(Stored);
				const at = doc.names.indexOf(name);
				if (at !== -1) doc.names.splice(at, 1);
				return at !== -1;
			}, context);
		},
		names: async (_args: object, context: Context) => {
			const { durable } = await open(context);
			const names = await durable.commit(async (tx) => [...(await tx.doc(Stored)).names], context);
			return names.map((name) => ({ name, lost: !memory().held.has(name) }));
		},
	};
}
