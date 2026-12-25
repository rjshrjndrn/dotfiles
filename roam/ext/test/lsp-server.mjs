// A false language server. It writes each message to the file argv[2]. The file `mode` beside it says how it starts, and the
// text of an opened file says what it finds and how it answers. It ignores each soft signal and, if it is not `soft`, the end of its input.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const log = process.argv[2];
const note = (line) => appendFileSync(log, `${JSON.stringify({ pid: process.pid, t: Date.now(), ...line })}\n`);
const file = join(dirname(log), "mode");
const [mode, wait] = existsSync(file) ? readFileSync(file, "utf8").split(" ") : ["ok"];
note({ method: "start", mode });
if (mode === "die") process.exit(1);
for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(signal, () => {});
if (mode === "soft") process.stdin.on("end", () => process.exit(0));
setInterval(() => {}, 1000);

const frame = (message) => {
	const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
	return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
};
const send = (message) => process.stdout.write(frame(message));
const SEVERITY = { error: 1, warning: 2, info: 3, hint: 4, plain: undefined };
const texts = new Map();
function items(uri) {
	return (texts.get(uri) ?? "").split("\n").flatMap((line, at) => {
		const [, severity, code, message] = /^(\w+)(?:\[(\w+)\])?: (.*)$/.exec(line) ?? [];
		if (!(severity in SEVERITY)) return [];
		return [{ range: { start: { line: at, character: 2 } }, severity: SEVERITY[severity], code: /^\d+$/.test(code) ? Number(code) : code, message: message.replaceAll("\\n", "\n") }];
	});
}
const HOW = {
	never: () => {},
	die: () => process.exit(1),
	late: (id, uri, ms) => setTimeout(() => send({ id, result: { kind: "full", items: items(uri) } }), Number(ms)),
	unchanged: (id) => send({ id, result: { kind: "unchanged", items: [] } }),
	empty: (id) => send({ id, result: { kind: "full" } }),
	refuse: (id) => send({ id, error: { code: -32603, message: "no" } }),
	garbage: () => process.stdout.write("Content-Length: 5\r\n\r\n{{{{{"),
	lost: () => process.stdout.write("Content-Length: 99999999\r\n\r\n{}"),
	// Empty lists that are not the answer, and then the answer.
	alone: (id, uri) => {
		send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [] } });
		for (const other of [id - 1, id + 1, null, String(id)]) send({ id: other, result: { kind: "full", items: [] } });
		HOW.late(id, uri, 100);
	},
	// 1 finding with the fields of the JSON text `hex`.
	raw: (id, _uri, hex) => send({ id, result: { kind: "full", items: [{ range: { start: { line: 0, character: 0 } }, ...JSON.parse(Buffer.from(hex, "hex").toString()) }] } }),
	// The header in small letters.
	small: (id, uri) => process.stdout.write(frame({ id, result: { kind: "full", items: items(uri) } }).toString().replace("Content-Length", "content-length")),
	// The answer in 2 parts, cut inside a character of 2 bytes.
	split: (id, uri) => {
		const all = frame({ id, result: { kind: "full", items: items(uri) } });
		const cut = all.indexOf(Buffer.from("é")) + 1;
		process.stdout.write(all.subarray(0, cut));
		setTimeout(() => process.stdout.write(all.subarray(cut)), 100);
	},
};
function take({ id, method, params, result }) {
	const uri = params?.textDocument?.uri;
	note({ method: method ?? "answer", uri: uri ?? params?.rootUri, changes: params?.changes, result, language: params?.textDocument?.languageId });
	if (method === "initialize" && mode !== "hang") setTimeout(() => send({ id, result: { capabilities: {} } }), mode === "busy" ? 0 : Number(wait ?? 0));
	if (method === "initialize" && mode === "busy") {
		held = [];
		setTimeout(() => {
			const messages = held;
			held = undefined;
			messages.forEach(take);
		}, Number(wait));
	}
	if (method === "initialized") send({ id: "c", method: "workspace/configuration", params: { items: [{ section: "a.b" }, { section: "x" }, {}] } });
	if (method === "initialized") send({ id: "r", method: "client/registerCapability", params: { registrations: [] } });
	if (method === "textDocument/didOpen") {
		if (texts.has(uri)) note({ method: "TWICE", uri });
		texts.set(uri, params.textDocument.text);
	}
	if (method === "textDocument/didClose") texts.delete(uri);
	if (method === "textDocument/diagnostic") {
		const [, how, ms] = /say: (\w+) ?(\w*)/.exec(texts.get(uri) ?? "") ?? [];
		if (how) HOW[how](id, uri, ms);
		else send({ id, result: { kind: "full", items: items(uri) } });
	}
}
/** `busy <ms>`: it answers `initialize` at once, and reads the next message after that time. */
let held;
let input = Buffer.alloc(0);
process.stdin.on("data", (data) => {
	input = Buffer.concat([input, data]);
	for (let head = input.indexOf("\r\n\r\n"); head >= 0; head = input.indexOf("\r\n\r\n")) {
		const end = head + 4 + Number(/Content-Length: (\d+)/.exec(input.subarray(0, head).toString())[1]);
		if (input.length < end) return;
		const message = JSON.parse(input.subarray(head + 4, end).toString());
		input = input.subarray(end);
		if (held) held.push(message);
		else take(message);
	}
});
