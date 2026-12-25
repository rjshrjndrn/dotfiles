// The header bridge: a program that Roam starts, between its pipes and an MCP server that needs a key in a header.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { until } from "./open.ts";

const BRIDGE = new URL("../bridge/bridge.mjs", import.meta.url).pathname;
const KEY = "FALSE-KEY-0001";
const headers = { "x-api-key": KEY };
const folder = mkdtempSync(join(tmpdir(), "roam-bridge-"));

const seen: { path: string; method: string; rpc?: string; headers: IncomingHttpHeaders }[] = [];
const away: string[] = [];
const at = (path: string) => seen.findLast((request) => request.path === path);
const server = createServer((request, answer) => {
	let body = "";
	request.on("data", (chunk) => (body += chunk));
	request.on("end", () => {
		const { method: rpc, id } = JSON.parse(body || "{}");
		const path = request.url as string;
		seen.push({ path, method: request.method as string, rpc, headers: request.headers });
		if (path === "/silent") return;
		if (path === "/restarted" && rpc !== "initialize") return answer.writeHead(404).end();
		if (path === "/garbage") return answer.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${KEY}\n\n`);
		if (path.startsWith("/away")) { // its body has no end
			answer.on("close", () => away.push(path));
			return answer.writeHead(Number(path.slice(-3)), { location: "/other" }).write("x");
		}
		const told = `no ${KEY} at http://${site}${path}`;
		if (path.startsWith("/drop") && request.method === "GET") {
			if (path === "/drop-type") return answer.writeHead(200, { "content-type": `text/${KEY}` }).end();
			return answer.writeHead(path === "/drop-expired" ? 404 : 403).end(told);
		}
		// The stream ends before the answer: with an id, the transport asks for the rest.
		if (path.startsWith("/drop") && rpc === "tools/list") {
			answer.writeHead(200, { "content-type": "text/event-stream" }).write(`${path === "/drop-no-id" ? "" : "id: 5\n"}retry: 10\ndata: {"jsonrpc":"2.0","method":"notifications/one"}\n\n`);
			return path === "/drop-reset" ? setTimeout(() => answer.destroy(), 50) : answer.end();
		}
		// A server that tells the key in its refusal.
		if (request.headers["x-api-key"] !== KEY || path === "/refuses") return answer.writeHead(401).end(`no ${request.headers["x-api-key"]}`);
		if (request.method !== "POST") return answer.writeHead(405).end();
		if (id === undefined) return answer.writeHead(202).end();
		const result = rpc === "initialize" ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "false", version: "1" } } : { rpc };
		answer.writeHead(200, { "content-type": "application/json", "mcp-session-id": "one", location: "/not-a-redirect" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
	});
});
let site = "";
before(async () => {
	await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
	site = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
	for (const child of children) child.kill("SIGKILL");
	server.closeAllConnections();
	server.close();
	rmSync(folder, { recursive: true });
});

const children: ChildProcess[] = [];
/** Starts the bridge as Roam does. */
function start(config: object | string, mode = 0o600, link = false) {
	let file = join(folder, `${Math.random()}.json`);
	writeFileSync(file, typeof config === "string" ? config : JSON.stringify(config), { mode });
	if (link) symlinkSync(file, (file += ".link"));
	const child = spawn(process.execPath, [BRIDGE, file]);
	children.push(child);
	const got = { out: "", err: "", code: undefined as number | null | undefined };
	child.stdout.on("data", (chunk) => (got.out += chunk));
	child.stderr.on("data", (chunk) => (got.err += chunk));
	child.stdin.on("error", () => {}); // the bridge ended before
	child.on("close", (code) => (got.code = code));
	const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
	const answers = () => got.out.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
	const ended = () => until("the end of the bridge", () => got.code !== undefined, 10_000);
	return { got, send, answers, end: () => child.stdin.end(), ended };
}

test("bridge: the server gets the header, Roam gets the answers", async () => {
	const x = start({ url: `http://${site}/mcp`, headers });
	x.send({ id: 1, method: "initialize", params: {} });
	await until("the first answer", () => x.answers().length === 1);
	x.send({ method: "notifications/initialized" });
	x.send({ id: "two", method: "tools/list" });
	await until("the second answer", () => x.answers().length === 2);
	assert.deepEqual(x.answers()[1], { jsonrpc: "2.0", id: "two", result: { rpc: "tools/list" } });
	x.end();
	await x.ended();
	assert.equal(x.got.code, 0);
	assert.equal(at("/mcp")?.method, "DELETE", "the server keeps the session");
	const posts = seen.filter(({ path, method }) => path === "/mcp" && method === "POST");
	assert.deepEqual(posts.map(({ rpc }) => rpc).sort(), ["initialize", "notifications/initialized", "tools/list"]);
	for (const { rpc, headers: sent } of posts) {
		assert.equal(sent["x-api-key"], KEY);
		// The version that both sides agreed on, as the protocol asks for.
		assert.equal(sent["mcp-protocol-version"], rpc === "initialize" ? undefined : "2025-06-18");
	}
});

test("bridge: only a file of mode 0600", async () => {
	for (const mode of [0o644, 0o640, 0o604, 0o700]) {
		const before = seen.length;
		const x = start({ url: `http://${site}/mcp`, headers }, mode);
		x.send({ id: 1, method: "initialize", params: {} });
		await x.ended();
		assert.deepEqual([x.got.code, x.got.out, seen.length], [1, "", before]);
		assert.match(x.got.err, /^bridge: the file must have mode 0600\n$/);
	}
	const x = start({ url: `http://${site}/mcp`, headers }, 0o600, true); // a link into a repo of dotfiles
	x.send({ id: 1, method: "initialize", params: {} });
	await until("the answer through a link", () => x.answers().length === 1);
	x.end();
	await x.ended();
});

test("bridge: a name in the place of a value is refused", async () => {
	const before = seen.length;
	for (const config of [{ url: `http://${site}/mcp`, headers: { "x-api-key": "${FALSE_KEY}" } }, { url: "http://${HOST}/mcp" }]) {
		const x = start(config);
		x.send({ id: 1, method: "initialize", params: {} });
		await x.ended();
		assert.deepEqual([x.got.code, x.got.out, x.got.err, seen.length], [1, "", "bridge: the file has a ${NAME}, write the real value\n", before]);
	}
});

test("bridge: no output has the address or the key, and Roam does not wait", async () => {
	const closed = createServer();
	await new Promise<void>((ready) => closed.listen(0, "127.0.0.1", ready));
	const dead = `127.0.0.1:${(closed.address() as AddressInfo).port}`;
	await new Promise((ready) => closed.close(ready));
	const clean = ({ got }: ReturnType<typeof start>) => {
		for (const secret of [KEY, site, dead]) assert.ok(!(got.out + got.err).includes(secret), got.out + got.err);
	};
	for (const [config, why] of [
		[{ url: `http://${dead}/mcp`, headers }, "TypeError ECONNREFUSED"],
		[{ url: `http://${site}/refuses`, headers }, "McpAuthRequiredError"],
		[{ url: "http://127.0.0.1:1/mcp", headers }, "TypeError"], // the reason "bad port" has no code, and a reason can have an address
		...[301, 302, 303, 307, 308].map((status) => [{ url: `http://${site}/away-${status}`, headers }, "bridge: the server redirects, write its final address in the file"] as const),
		[{ url: `http://${site}/mcp`, headers: { "x-api-key": `${KEY}\n${KEY}` } }, "TypeError"],
	] as const) {
		const x = start(config);
		x.send({ method: "notifications/initialized" });
		x.send({ id: 6, result: {} }); // an answer of Roam: it gets no answer
		x.send({ id: 0, method: "tools/list" }); // 0 is an id too
		await until("an answer", () => x.answers().length === 1);
		assert.deepEqual(x.answers(), [{ jsonrpc: "2.0", id: 0, error: { code: -32000, message: why } }]);
		await until("the reasons in the log", () => x.got.err === `${why}\n`.repeat(3));
		if (config.url.includes("/away")) await until("the end of the redirect", () => away.filter((path) => config.url.endsWith(path)).length === 3);
		x.end();
		await x.ended();
		clean(x);
	}
	const x = start({ url: `http://${site}/garbage`, headers });
	x.send({ id: 7, method: "tools/list" });
	await until("an answer", () => x.answers().length === 1);
	assert.ok(x.answers()[0].error);
	assert.equal(x.got.err, "SyntaxError\n");
	x.end();
	await x.ended();
	clean(x);
	assert.ok(!seen.some(({ path }) => path === "/other"), "a redirect takes the key to another place");
	for (const config of [`{"url":"http://${site}/mcp","headers":{"x-api-key":"${KEY}"`, KEY, { url: `${KEY} ${site}` }, "null"]) {
		const x = start(config);
		await x.ended();
		assert.equal(x.got.code, 1);
		assert.match(x.got.err, /^\w+Error( [A-Z_]+)?\n$/);
		clean(x);
	}
	const none = spawn(process.execPath, [BRIDGE, join(folder, "not-there.json")]);
	let why = "";
	none.stderr.on("data", (chunk) => (why += chunk));
	await until("the reason of a missing file", () => why);
	assert.equal(why, "Error ENOENT\n");
});

test("bridge: a broken stream shows no address and no key", async () => {
	for (const [path, reason] of [
		["/drop", "McpHttpError"],
		["/drop-expired", "McpHttpError"],
		["/drop-type", "McpHttpError"],
		["/drop-reset", "McpHttpError"],
		["/drop-no-id", ""],
	]) {
		const x = start({ url: `http://${site}${path}`, headers });
		x.send({ id: 1, method: "initialize", params: {} });
		await until("the first answer", () => x.answers().length === 1);
		x.send({ method: "notifications/initialized" }); // the transport opens its own stream
		if (reason) await until(`the refusal of the stream of ${path}`, () => /Error/.test(x.got.err));
		x.send({ id: 0, method: "tools/list" });
		await until(`the answer of ${path}`, () => x.answers().some(({ id }) => id === 0), 10_000);
		assert.deepEqual(x.answers().at(-1), { jsonrpc: "2.0", id: 0, error: { code: -32603, message: "bridge: the server's answer broke off" } });
		x.end();
		await x.ended();
		for (const secret of [KEY, site]) assert.ok(!(x.got.out + x.got.err).includes(secret), x.got.out + x.got.err);
	}
});

test("bridge: the end of the input ends it, also with an open request", async () => {
	const x = start({ url: `http://${site}/silent`, headers });
	x.send({ id: 1, method: "initialize", params: {} });
	await until("the request", () => seen.some(({ path }) => path === "/silent"));
	x.end();
	await x.ended();
	assert.equal(x.got.code, 0);
});

test("bridge: a restart of the server ends it, because Roam then starts it again", async () => {
	const x = start({ url: `http://${site}/restarted`, headers });
	x.send({ id: 1, method: "initialize", params: {} });
	await until("the first answer", () => x.answers().length === 1);
	x.send({ id: 2, method: "tools/list" });
	await x.ended();
	assert.deepEqual([x.got.code, x.got.err], [1, "McpSessionExpiredError\n"]);
});
