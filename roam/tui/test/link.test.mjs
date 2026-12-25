// How the link finds a loss, and which errors of `attach` are a refusal.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { after, afterEach, before, test } from "node:test";
import { attach } from "../src/link.mjs";
import { startRoam } from "./fixture.ts";
import { startProxy } from "./proxy.mjs";
import { until } from "./terminal.mjs";

let roam, proxy, options;
before(async () => {
	roam = await startRoam(["ONE"]);
	proxy = await startProxy(roam.url);
	options = { ...roam, url: proxy.url, heartbeat: { ping: 200, close: 600 } };
});
afterEach(() => {
	proxy.cut();
	proxy.refuse = false;
});
after(async () => {
	proxy?.close();
	await roam?.close();
});
const msToClose = async (link) => {
	const start = performance.now();
	await link.closed;
	return performance.now() - start;
};

test("a cut: the link closes at once, and an open call fails", async () => {
	const link = await attach(options);
	await link.newest(); // a call before the first answer waits longer: the agent must not wait for it
	proxy.up = false;
	const call = assert.rejects(link.newest(), /the link closed/);
	proxy.cut();
	assert.ok((await msToClose(link)) < 500);
	await call;
	assert.equal(link.isOpen(), false);
});
test("a freeze: the silence ends the link, also when no close frame comes back", async () => {
	const link = await attach(options);
	proxy.up = proxy.down = false;
	const ms = await msToClose(link);
	assert.ok(ms > 300 && ms < 10_000, `${ms} ms`);
});
test("a silent but good link stays open", async () => {
	const link = await attach(options);
	assert.equal(await Promise.race([link.closed, new Promise((r) => setTimeout(r, 1500, "open"))]), "open");
	link.close();
});
test("Ctrl+Z longer than the silence permits: a good link stays open at the wake", async () => {
	const program = `
		import { attach } from ${JSON.stringify(new URL("../src/link.mjs", import.meta.url).href)};
		const link = await attach(JSON.parse(process.env.OPTIONS));
		link.closed.then(() => console.log("closed"));
		process.on("SIGCONT", () => setTimeout(async () => console.log("newest", await link.newest()), 1500));
		console.log("ready");`;
	const { url, token, session, heartbeat } = options;
	const env = { ...process.env, OPTIONS: JSON.stringify({ url, token, session, heartbeat }) };
	const child = spawn(process.execPath, ["--input-type=module", "-e", program], { env, stdio: ["ignore", "pipe", "inherit"] });
	let out = "";
	child.stdout.on("data", (text) => (out += text));
	try {
		await until("the child", () => out.includes("ready"));
		child.kill("SIGSTOP");
		await new Promise((r) => setTimeout(r, 2000));
		child.kill("SIGCONT");
		await until("the answer", () => out.includes("newest"));
		assert.equal(out.includes("closed"), false);
	} finally {
		child.kill("SIGKILL");
	}
});
test("a refusal: a wrong token, and a session that this person cannot see", async () => {
	const token = "Roam closed the connection. Check --url and PI_ROAM_TOKEN.";
	await assert.rejects(attach({ ...options, token: "wrong" }), { message: token, refused: true });
	const start = performance.now();
	const session = roam.session.replace(/.{12}$/, "000000000000");
	await assert.rejects(attach({ ...options, session }), (error) => {
		assert.match(error.message, /^Roam did not open the session .*: .*nothing given here/);
		return error.refused === true;
	});
	assert.ok(performance.now() - start < 10_000, "not only at the timeout");
});
test("a right that Roam takes away on an open link: the link closes, and the next attach is a refusal", async () => {
	const { token, leave } = await roam.guest();
	const link = await attach({ ...options, token });
	await leave();
	const late = new Promise((r) => setTimeout(r, 3000, "still open"));
	assert.equal(await Promise.race([link.closed, late]), undefined);
	await assert.rejects(attach({ ...options, token }), { message: /^Roam did not open the session/, refused: true });
});
test("no refusal: the server is down, a proxy gives 502, the network is frozen", async () => {
	const notRefused = (error) => error.refused === false;
	proxy.refuse = true;
	await assert.rejects(attach(options), notRefused);
	proxy.refuse = false;
	await assert.rejects(attach({ ...options, url: "ws://127.0.0.1:9/chord" }), notRefused);
	const { createServer } = await import("node:http");
	const gateway = createServer((_request, answer) => answer.writeHead(502).end()).listen(0, "127.0.0.1");
	gateway.on("upgrade", (_request, socket) => socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
	await until("the gateway", () => gateway.listening);
	await assert.rejects(attach({ ...options, url: `ws://127.0.0.1:${gateway.address().port}/chord` }), notRefused);
	gateway.close();
	proxy.up = proxy.down = false;
	await assert.rejects(attach({ ...options, timeout: 400 }), notRefused);
});
