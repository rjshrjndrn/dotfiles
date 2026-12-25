// lsp: after a good `edit` or `write`, what the language servers find in that 1 file. The rules are in model/Lsp.tla.
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { type Context, type StoreSelf, untilAborted } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type ExecutionEnv, type Extension, type HookApi, hook, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { type MachineProcess, MachineProcesses, type MachineProcessOptions, type MachineProcessStarter } from "@earendil-works/pi-roam/v1/worker/environments";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { library } from "./user.ts";

type Language = { extensions: string[]; languageId: string };
type Config = { command: string; args: string[]; languages: Language[]; rootMarkers: string[]; settings?: object };
type Finding = { range: { start: { line: number; character: number } }; severity?: number; code?: number | string; message: string };
type Answer = { result?: { kind?: string; items?: Finding[] } };
type Say = (method: string, params: object) => void;
type Server = {
	machine: string;
	live: boolean;
	ready: Promise<void>;
	/** The edits that need it now. */
	users: number;
	/** The last work with an open file. */
	turn: Promise<unknown>;
	say: Say;
	ask: (method: string, params: object) => Promise<Answer>;
	end: (reason: string) => void;
};

/** Only these answer a direct question about 1 file. */
const SERVERS = ["typescript", "basedpyright", "ruff"];
/** The code that they look for by themselves. The settings have more endings: with them, a udev file gets errors of JavaScript. */
const CODE = /\.([cm]?[jt]s|[jt]sx|pyi?)$/;
const TAIL = " (view of other files can be old; the project's check decides)";
const [LINES, CHARS, TRIES, GRACE, MAX] = [20, 300, 3, 500, 4];

function userServers() {
	const { lsp } = library("settings.json") as { lsp?: { servers?: Record<string, Config> } };
	const found = Object.entries(lsp?.servers ?? {}).filter(([name]) => SERVERS.includes(name));
	if (found.length === 0) throw new Error("settings.json has no language server for this port");
	return Object.fromEntries(found);
}
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** Each text from outside goes through this. With a new line in it, a file name could make a claim of its own. */
const lineOf = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").slice(0, CHARS).toWellFormed();

/** `mise` runs the commands in a config of the repo, so it reads no config. Then it does not know the user's Node either. */
function argvOf({ command, args }: Config) {
	if (basename(command) !== "mise") return [command, ...args];
	const safe = args.includes("--no-config") ? [] : ["--no-config"];
	return [command, ...safe, ...args.flatMap((arg) => (arg.startsWith("npm:") ? ["node@26", arg] : [arg]))];
}

/** The time of 1 edit. Each wait of the port is `within` it. */
function limit(signal?: AbortSignal) {
	const from = Date.now();
	const { promise, reject } = Promise.withResolvers<never>();
	let timer: NodeJS.Timeout | undefined;
	const set = (seconds: number) => {
		clearTimeout(timer);
		timer = setTimeout(() => reject(new Error(`no answer in ${seconds} s`)), from + seconds * 1000 - Date.now());
	};
	set(2);
	const stop = () => reject(new Error("stopped"));
	signal?.addEventListener("abort", stop, { once: true });
	if (signal?.aborted) stop();
	/** After the end of the time it always fails. */
	const within = <T>(work: Promise<T>) => Promise.race([promise, work]);
	return { set, within };
}

/** The servers, 1 for each machine, name and root, and MAX at most. */
function pool() {
	/** The one with the oldest last use is the first. */
	const running = new Map<string, Server>();
	/** The failed starts in a row, with no answer between them. A silent server is one too. */
	const fails = new Map<string, number>();
	let closed = false;
	/** The end of all servers that were ended. A new one waits for it, so there is never 1 more. */
	let ending: Promise<unknown> = Promise.resolve();

	/** basedpyright leaves its temporary folder after a kill, but not after the end of its input. */
	function quit(process: MachineProcess) {
		const gone = process.exited.catch(() => {});
		process.closeStdin();
		const killed = Promise.race([gone, sleep(GRACE)]).then(() => process.close());
		ending = Promise.all([ending, killed.then(() => gone)]);
	}

	/** No `await` here: between a test and a start, a second edit would start a second server. */
	function get(key: string, machine: string, config: Config, root: string, starts: () => void, open: (options: MachineProcessOptions) => Promise<MachineProcess>) {
		if (closed) throw new Error("the plugin ended");
		if ((fails.get(key) ?? 0) >= TRIES) throw new Error("off");
		const found = running.get(key);
		if (found) {
			running.delete(key);
			running.set(key, found);
			return found;
		}
		if (running.size >= MAX) {
			const idle = [...running.values()].find(({ live, users }) => live && users === 0);
			if (!idle) throw new Error(`${MAX} servers are busy`);
			idle.end("another server needs its place");
		}
		starts();
		const { promise: gone, reject } = Promise.withResolvers<never>();
		gone.catch(() => {});
		/** The questions without an answer. */
		const waits = new Map<unknown, (answer: Answer) => void>();
		let [input, last]: [Buffer, number] = [Buffer.alloc(0), 0];
		let process: MachineProcess | undefined;
		const send = (message: object) => {
			const body = JSON.stringify({ jsonrpc: "2.0", ...message });
			process?.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
		};
		const say: Say = (method, params) => send({ method, params });
		const ask = (method: string, params: object) => {
			if (waits.size >= TRIES) end(`no answer to ${TRIES} questions`);
			const id = ++last;
			const answer = new Promise<Answer>((done) => waits.set(id, done));
			send({ id, method, params });
			return Promise.race([gone, answer]);
		};
		const end = (reason: string) => {
			if (running.get(key) !== server) return;
			running.delete(key);
			if (!server.live || waits.size >= TRIES) fails.set(key, (fails.get(key) ?? 0) + 1);
			reject(new Error(server.live ? reason : `failed start: ${reason}`));
			if (process) quit(process);
		};
		const setting = ({ section }: { section?: string }) =>
			(section?.split(".") ?? []).reduce((value: unknown, part) => (value as Record<string, unknown> | undefined)?.[part], config.settings) ?? null;
		const take = ({ id, method, params, ...answer }: { id?: unknown; method?: string; params?: { items: { section?: string }[] } } & Answer) => {
			if (method === undefined) {
				waits.get(id)?.(answer);
				waits.delete(id);
				if (server.live) fails.delete(key);
			} else if (id !== undefined) {
				// Each request needs an answer, also one that the port does not know.
				send({ id, result: method === "workspace/configuration" ? params?.items.map(setting) : null });
			}
		};
		const onStdout = (bytes: Uint8Array) => {
			try {
				input = Buffer.concat([input, bytes]);
				for (let head = input.indexOf("\r\n\r\n"); head !== -1; head = input.indexOf("\r\n\r\n")) {
					const to = head + 4 + Number(/Content-Length: (\d+)/i.exec(input.toString("latin1", 0, head))?.[1]);
					if (input.length < to) return;
					take(JSON.parse(input.toString("utf8", head + 4, to)));
					input = input.subarray(to);
				}
			} catch {
				end("invalid answer");
			}
		};
		async function start() {
			await ending;
			process = await open({ argv: argvOf(config), onStdout });
			process.exited.catch(() => {}).then(() => end("the server ended"));
			if (running.get(key) !== server) return quit(process); // ended while it was not there yet
			const uri = pathToFileURL(root).href;
			const capabilities = { workspace: { configuration: true }, textDocument: { publishDiagnostics: {}, diagnostic: { dynamicRegistration: true } } };
			await ask("initialize", { processId: null, rootUri: uri, workspaceFolders: [{ uri, name: basename(root) }], capabilities });
			say("initialized", {});
			say("workspace/didChangeConfiguration", { settings: config.settings ?? {} });
			server.live = true;
		}
		const server: Server = { machine, live: false, users: 0, ready: Promise.resolve(), turn: Promise.resolve(), say, ask, end };
		running.set(key, server);
		server.ready = start().catch((error) => end(messageOf(error)));
		return server;
	}
	const close = () => {
		closed = true;
		for (const server of running.values()) server.end("the plugin ended");
		return ending;
	};
	return { running, get, close };
}

/** The nearest folder with a marker, or else the folder of the session. */
async function rootOf(path: string, markers: string[], env: ExecutionEnv, context: Context) {
	for (let folder = dirname(path); ; folder = dirname(folder)) {
		const found = await Promise.all(markers.map((marker) => env.fileInfo(join(folder, marker), context)));
		if (found.some(({ ok }) => ok)) return folder;
		if (folder === dirname(folder)) return env.cwd;
	}
}

const languageOf = ({ languages }: Config, file: string) =>
	CODE.test(file) ? languages.find(({ extensions }) => extensions.some((end) => file.endsWith(end)))?.languageId : undefined;

function textOf(server: string, file: string, { result }: Answer, line: (text: string) => string) {
	if (result?.kind !== "full" || !Array.isArray(result.items)) throw new Error("invalid answer");
	const [errors, warnings] = [1, 2].map((wanted) => (result.items as Finding[]).filter(({ severity = 1 }) => severity === wanted));
	const lines = [...errors, ...warnings].map(({ range: { start }, severity = 1, message, code }) => {
		const kind = severity === 1 ? "error" : "warning";
		return `${start.line + 1}:${start.character + 1} ${kind} ${line(message)}${code === undefined ? "" : ` (${line(String(code))})`}`;
	});
	const more = lines.length > LINES ? [`and ${lines.length - LINES} more`] : [];
	const count = lines.length === 0 ? "no finding" : `${errors.length} errors, ${warnings.length} warnings`;
	return [`[lsp] ${server}: ${line(file)}: ${count}${TAIL}`, ...lines.slice(0, LINES), ...more].join("\n");
}

export function lsp(name: string, self: Pick<StoreSelf, "registry" | "onLive">, clean = (text: string) => text, configs: Record<string, Config> = userServers()): Extension {
	const harness = self.registry(SessionHarness);
	const processes = self.registry(MachineProcesses);
	const servers = pool();
	// `clean` takes the secrets out. After a cut, it would not know the rest of one.
	const line = (text: string) => lineOf(clean(text));
	// A worker that ends takes its servers with it. A reload of the plugin does not.
	self.onLive((ctx) => untilAborted(ctx).finally(servers.close));

	/** Finds the file, and tells each server of its machine that it changed. */
	async function locate(tool: string, file: string, api: Pick<HookApi, "conversationId">, context: Context) {
		const location = await harness.value?.location(conversationKey(api.conversationId), context);
		const env = location && (await harness.value?.env(location, context));
		if (!env) throw new Error("no folder for this conversation");
		const found = await env.absolutePath(file, context);
		if (!found.ok) throw found.error;
		const uri = pathToFileURL(found.value).href;
		// 1 is "created", 2 is "changed". basedpyright does not see a new file with 2.
		const changes = [{ uri, type: tool === "write" ? 1 : 2 }];
		// A server that starts can have read the old text already. It gets the notice after its start.
		for (const { ready, machine, say } of servers.running.values()) if (machine === env.id) void ready.then(() => say("workspace/didChangeWatchedFiles", { changes }));
		return { env, path: found.value, uri };
	}

	const afterTool = async (call: { name: string; arguments: object }, result: { isError?: boolean; output: readonly object[] }, api: HookApi, context: Context) => {
		if ((call.name !== "edit" && call.name !== "write") || result.isError) return undefined;
		const { path: file } = call.arguments as { path: string };
		const { within, set } = limit(context.abortSignal);
		const place = locate(call.name, file, api, context);

		async function check([server, config]: [string, Config], languageId: string) {
			const { env, path, uri } = await within(place);
			const root = await within(rootOf(path, config.rootMarkers, env, context));
			const open = (options: MachineProcessOptions) => (processes.value as MachineProcessStarter).start(env, options, context);
			const live = servers.get(JSON.stringify([env.id, server, root]), env.id, config, root, () => set(5), open);
			live.users++;
			// 1 open file at a time: the close of another edit makes an answer empty.
			const work = Promise.all([live.ready, live.turn]).then(async () => {
				const text = await within(env.readTextFile(path, context));
				if (!text.ok) throw text.error;
				live.say("textDocument/didOpen", { textDocument: { uri, languageId, version: 1, text: text.value } });
				try {
					return await within(live.ask("textDocument/diagnostic", { textDocument: { uri } }));
				} finally {
					live.say("textDocument/didClose", { textDocument: { uri } });
				}
			});
			live.turn = work.catch(() => {}).then(() => live.users--);
			return textOf(server, file, await within(work), line);
		}
		const checks = Object.entries(configs).flatMap((entry) => {
			const language = languageOf(entry[1], file);
			return language ? [check(entry, language).catch((error) => `[lsp] ${entry[0]}: not checked (${line(messageOf(error))})`)] : [];
		});
		const blocks = await Promise.all(checks);
		// Also for a file without a server: the next edit comes after the notice.
		await within(place).catch(() => {});
		return blocks.length === 0 ? undefined : { ...result, output: [...result.output, { type: "text", text: blocks.join("\n") }] };
	};
	return { name, hooks: [hook(ToolTask, { afterTool: afterTool as never })] };
}
