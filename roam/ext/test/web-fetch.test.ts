// web_fetch: the text of a page, from a false web server. The first tests call the tool, the last ones a real Roam server.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { codeToHtml } from "shiki"; // Roam brings it
import * as names from "../../../pi/.pi/agent/sec-lib/names.ts";
import * as redact from "../../../pi/.pi/agent/sec-lib/redact.ts";
import * as spawn from "../../../pi/.pi/agent/sec-lib/spawn.ts";
import { cleanStart, type Lib, memory, withoutSecrets } from "../src/sec.ts";
import { webFetch } from "../src/web-fetch.ts";
import { open, textOf, until } from "./open.ts";

const KB = 1024;
const OPEN = "[web_fetch: the page ends in an open tag, comment or script. Text can be missing]";
const CUT = "web_fetch: cut. You get the first 50 KB of the text, from the first 10 MB of the page";
type Page = [type: string, body: string | Buffer, status?: number, more?: Record<string, string>];
const html = (body: string): Page => ["text/html; charset=utf-8", body];
const PAGE = `<!DOCTYPE html><html><head><title>Title</title><style>p { x }</style><SCRIPT src="a">var a = "<p>no</p>";</SCRIPT ></head>
<body><!-- <p>no</p>
--><h1 class="a">Head</h1><p>One <b>bo</b>ld <a href="/x">link</a>&nbsp;&lt;tag&gt; &amp;lt; &quot;&#39;&apos;&#x27; &#169; &mdash; &constructor;</p>


<pre>if x:
    y</pre><ul><li>1</li><li>2</li></ul></body></html>`;
const PAGE_TEXT = `Title\nHead\nOne bold link <tag> &lt; "''' © &mdash; &constructor;\nif x:\n    y\n1\n2`;
const TEXT = "  a <b>\n\n\n&amp; b\n";
const PAGES: Record<string, Page> = {
	"/text": ["text/plain", TEXT],
	"/json": ["application/ld+json; charset=utf-8", '{"a":"<b>"}'],
	"/none": ["", TEXT],
	"/empty": ["text/plain", "", 204],
	"/html": html(PAGE),
	"/charset-text": ["text/html", "<p>charset=iso-8859-1 é</p>"],
	"/attribute": html('<p>A</p><a title="<script>">B</a><input value=\'<style> <!--\'><p>C</p><i data-x = "a > b">D</i><p title=it\'s>E</p><a href="/a" class=\'b\' title="a > b" rel=c>F</a>'),
	"/custom": html("<p>A</p><script-loader src=a>B</script-loader><style-guide>C</style-guide>"),
	"/links": html('<nav><a href="/">Home</a><a href="/a"><b>About</b></a><A>Blog</A></nav><abbr>x</abbr><abbr>y</abbr>'),
	"/words": html("H<sub>2</sub>O <i>H</i><sub>2</sub>O <b>un</b><i>believable</i> <span>10</span><span>px</span> <span>日本</span><span>語</span> <ruby>漢<rp>(</rp><rt>kan</rt><rp>)</rp></ruby> <dfn>a</dfn><samp>b</samp> x<sup>2</sup>"),
	"/pre": html('<pre class="a"><a href="#1">10</a><a href="#2">px</a>\n<a>x</a><a>y</a></pre><a>B</a><a>C</a>'),
	"/entities": html("don&#8217;t &#x2014; &#X41; &#0; &#x110000; &#99999999999; &#60;b&#62; &#65"),
	"/latin": ["text/html; charset=ISO-8859-1", Buffer.from("<p>caf\xe9</p>", "latin1")],
	"/latin-meta": ["text/html", Buffer.from('<!-- a long start of the page -->'.padEnd(900) + '<meta charset="windows-1252"><p>caf\xe9 \x80</p>', "latin1")],
	"/utf16": ["text/plain; charset=utf-16le", Buffer.from("café", "utf16le")],
	"/no-charset": ["text/plain; charset=none-such", "café"],
	"/word": html("OK"), // the header's charset and the first word of the page
	"/header-first": html('<meta charset="windows-1252"><p>café</p>'),
	"/meta-bad": ["text/html", '<meta charset="none-such"><p>café</p>'],
	"/meta-text": ["text/html", "<p>charset=utf-16le</p><p>café</p>"],
	"/meta-utf16": ["text/html", '<meta charset="utf-16le"><p>café</p>'], // a page that can say so has 1 byte for each letter
	"/fifty": ["text/plain", "a".repeat(50 * KB)],
	"/long": ["text/plain", `a${"é".repeat(50 * KB)}`],
	"/lines": ["text/plain", "a\n".repeat(30 * KB)],
	"/short-lines": ["text/plain", "a\n".repeat(20 * KB)],
	"/twelve": ["text/plain", "0123456789".repeat(1200)],
	"/late": html(`<p>A</p><script>${"x".repeat(10 * KB * KB)}</script><p>B</p>`),
	"/404": ["text/plain", "BODY", 404],
	"/500": ["text/plain", "BODY", 500],
	"/422": ["application/json", '{"error":"field q is required"}', 422],
	"/long-404": ["text/html", `<style>p{}</style><p>${"no such page ".repeat(100)}</p>`, 404],
	"/image-404": ["image/png", "BODY", 404],
	"/octet": ["application/octet-stream", TEXT],
	"/octet-image": ["application/octet-stream", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1])],
	"/bad-gzip": ["text/plain", "not gzip", 200, { "content-encoding": "gzip" }],
	"/broken": ["text/plain", "START", 200, { "content-length": "1000" }],
	"/xhtml": ["application/xhtml+xml", "<p>A</p>"],
	"/yaml": ["application/x-yaml", "a: <b>"],
	"/ten-mb": html("<p>A</p>".padEnd(10 * KB * KB)),
	"/ten-mb-and-1": html("<p>A</p>".padEnd(10 * KB * KB + 1)),
	"/image": ["image/png", "BODY"],
	"/zip": ["application/zip", "BODY"],
	"/false-type": ["text/html", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1])],
	"/to-text": ["", "", 302, { location: "/text" }],
	"/to-file": ["", "", 302, { location: "file:///etc/hostname" }],
	"/to-data": ["", "", 302, { location: "data:text/plain,secret" }],
	"/to-itself": ["", "", 302, { location: "/to-itself" }],
	// Each start of these has no end: a pattern that looks for it again and again blocks the worker for hours.
	...Object.fromEntries(["<script></script", "<a ", "<!--", "</", "&#", " ", '<a b="', "<a b='", "=", "<a =", "<i></i>", "<", "<script ", "<!-- >"].map((part, n) => [`/slow${n}`, html(part.repeat((10 * KB * KB) / part.length))])),
	"/slow-tag": html(`<a ${'x="y" '.repeat(1_700_000)}`), // 1 tag; without a limit, the search throws a RangeError
};

const seen: { path: string; headers: IncomingMessage["headers"]; closed: boolean }[] = [];
const at = (path: string) => seen.findLast((request) => request.path === path);
const server = createServer((request, answer: ServerResponse) => {
	const path = request.url as string;
	const entry = { path, headers: request.headers, closed: false };
	seen.push(entry);
	answer.on("close", () => (entry.closed = true));
	if (path === "/silent") return;
	if (path.startsWith("/endless")) {
		answer.writeHead(path.endsWith("404") ? 404 : 200, { "content-type": path.endsWith("image") ? "image/png" : "text/html" });
		const more = () => { while (!entry.closed && answer.write("0123456789abcdef".repeat(4 * KB))); };
		answer.on("drain", more);
		return more();
	}
	if (path.startsWith("/stalled")) return void answer.writeHead(path.endsWith("404") ? 404 : 200, { "content-type": "text/plain" }).write("START");
	const [type, body, status = 200, more = {}] = PAGES[path];
	answer.writeHead(status, { ...(type && { "content-type": type }), ...more });
	if (path === "/broken") answer.write(body, () => request.socket.destroy());
	else answer.end(body);
});
let site = "";
before(async () => {
	await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
	site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
	server.closeAllConnections();
	server.close();
});

type Fetch = typeof fetch;
/** Calls the tool without Roam: the text, then what Roam adds for the model. `env` is where the agent works; `send` stands for the machine there. */
async function get(url: string, { timeout, signal, send = fetch, clean = (text) => text }: { timeout?: number; signal?: AbortSignal; send?: Fetch; clean?: typeof cleanStart } = {}) {
	const env = {};
	const asked: unknown[] = [];
	const machine = { fetch: (from: unknown, context: unknown) => (asked.push(from, context), send) };
	const [tool] = webFetch("test", { value: machine } as never, clean).tools as unknown as { execute: (args: object, api: object, context: object) => Promise<{ output: { text: string }[]; diagnostics?: { message: string }[] }> }[];
	const context = { abortSignal: signal };
	const { output, diagnostics = [] } = await tool.execute({ url: url.startsWith("/") ? site + url : url, timeout }, { env }, context);
	assert.deepEqual(asked, [env, context]);
	assert.equal(output.length, 1);
	return [output[0].text, ...diagnostics.map(({ message }) => message)].join("\n");
}
const refused = (url: string, why: RegExp, more = {}) => assert.rejects(get(url, more), why, url);

test("web_fetch: text stays whole, HTML loses its tags", async () => {
	for (const [path, text] of [
		["/text", TEXT],
		["/json", '{"a":"<b>"}'],
		["/none", TEXT],
		["/empty", ""],
		["/html", PAGE_TEXT],
		["/charset-text", "charset=iso-8859-1 é"],
		["/attribute", "A\nB\nC\nD\nE\nF"],
		["/custom", "A\nB\nC"],
		["/entities", "don’t — A &#0; &#x110000; &#99999999999; <b> &#65"],
		["/latin", "café"],
		["/latin-meta", "café €"],
		["/utf16", "café"],
		["/no-charset", "café"],
		["/word", "OK"],
		["/header-first", "café"],
		["/meta-bad", "café"],
		["/meta-text", "charset=utf-16le\ncafé"],
		["/meta-utf16", "café"],
		["/octet", TEXT],
		["/xhtml", "A"],
		["/yaml", "a: <b>"],
		["/to-text", TEXT],
	]) assert.equal(await get(path), text, path);
	assert.match(at("/html")?.headers.accept ?? "", /^text\/markdown, \*\/\*/);
});

const CODE = {
	css: "p { margin: 10px 2em; width: 50%; }\n.a { top: 1rem; color: #fff }",
	python: 'print("Hello\\nWorld\\tend")\nif x:\n    x = 0x1F + 10j',
	typescript: "const a: Array<string> = [];\nconst u = `${a}px`;\nlet n = 10n;",
	html: '<a href="x">link</a><b>bold</b>',
};
test("web_fetch: no character inside a word or in code", async () => {
	assert.equal(await get("/words"), "H2O H2O unbelievable 10px 日本語 漢(kan) ab x2");
	assert.equal(await get("/pre"), "10px\nxy\nB C");
	assert.equal(await get("/links"), "Home About Blog\nxy");
	for (const [lang, code] of Object.entries(CODE)) {
		PAGES["/code"] = html(await codeToHtml(code, { lang, theme: "github-dark" }));
		assert.equal(await get("/code"), code, lang);
	}
});

test("web_fetch: what only the end of the page closes gives a line", async () => {
	for (const end of ["", "\n", "</body></html>"])
		for (const open of ["<!-- b", "<script>b", "<style>b", '<a href="b>c</a>', "<a title='b>c</a>", "<a href"]) {
			PAGES["/open"] = html(`<p>A</p>${open}${open === "<a href" ? end.trim().slice(0, -1) : end}`);
			assert.equal(await get("/open"), `A\n${OPEN}`, open + end);
		}
	for (const closed of ["<!-- b -->", "<script>b</script>", '<a href="b>c">', "<a title='b>c'>"]) {
		PAGES["/open"] = html(`<p>A</p>${closed}`);
		assert.equal(await get("/open"), "A", closed);
	}
});

test("web_fetch: at most 50 KB of text, and it says so", async () => {
	assert.equal(await get("/fifty"), "a".repeat(50 * KB));
	assert.equal(await get("/long"), `a${"é".repeat(25 * KB - 1)}\n${CUT}`);
	assert.equal(await get("/late"), `A\n${OPEN}\n${CUT}`);
	assert.equal(await get("/ten-mb"), "A");
	assert.equal(await get("/ten-mb-and-1"), `A\n${CUT}`);
	const endless = await get("/endless");
	assert.equal(endless, `${"0123456789abcdef".repeat((50 * KB) / 16)}\n${CUT}`);
	await until("the end of the request", () => at("/endless")?.closed);
});

test("web_fetch: a secret value is cleaned before each cut", async () => {
	const clean = (text: string) => text.replaceAll("hunter2-FAKE", "***");
	const send = (status: number, before: number) => (async () => new Response(`${"a".repeat(before)}hunter2-FAKE`, { status, headers: { "content-type": "text/plain" } })) as Fetch;
	assert.equal(await get("/", { clean, send: send(200, 50 * KB - 3) }), `${"a".repeat(50 * KB - 3)}***`);
	await assert.rejects(get("/", { clean, send: send(404, 297) }), { message: `HTTP 404, the start of the body: ${"a".repeat(297)}***` });
});

/** Runs `work` with these values in the memory of `sec`, as in a worker. */
async function holding(values: string[], work: () => Promise<void>) {
	const shared = memory();
	Object.assign(shared, { lib: { ...names, ...redact, ...spawn } as unknown as Lib, every: values.map((value) => ({ name: "K", value })) });
	await work().finally(() => Object.assign(shared, { lib: undefined, every: [] }));
}
const answers = (text: string) => (async () => new Response(text, { headers: { "content-type": "text/plain" } })) as Fetch;
test("web_fetch: the cut of a large page shows no part of a value, in each form and at each place", async () => {
	const value = "hunter2+FAKE/9f8e7d6c5b4a";
	const all = (text: string) => [...text].map((letter) => `%${letter.charCodeAt(0).toString(16)}`).join("");
	await holding([value], async () => {
		for (const form of [...redact.forms(value), all(value), encodeURIComponent(encodeURIComponent(value)), all(all(value))])
			for (let before = 0; before <= form.length; before++) {
				const page = `${"a".repeat(50 * KB - before)}${form}${" 50% tail".repeat(20 * KB)}`;
				assert.equal(await get("/", { clean: cleanStart, send: answers(page) }), `${withoutSecrets(page).slice(0, 50 * KB)}\n${CUT}`, `${form}, ${before} characters before the cut`);
			}
	});
	const key = "0123456789abcdef".repeat(300);
	await holding([key], async () => {
		// The values are much longer than their names: the cut comes later in the page.
		for (const count of [1, 100, 800]) {
			const page = `${key} text `.repeat(count).trim();
			const all = withoutSecrets(page);
			assert.equal(await get("/", { clean: cleanStart, send: answers(page) }), all);
			const more = "tail ".repeat(20 * KB);
			assert.equal(await get("/", { clean: cleanStart, send: answers(`${page} ${more}`) }), `${`${all} ${more}`.slice(0, 50 * KB)}\n${CUT}`);
		}
		// 10 values become 10 short names. Then the first 100 KB of the page end in value 11, and its start would be in the first 50 KB.
		const page = `${"a".repeat(50 * KB - 600)}${`${key} `.repeat(12)}${"tail ".repeat(20 * KB)}`;
		assert.equal(await get("/", { clean: cleanStart, send: answers(page) }), `${withoutSecrets(page).slice(0, 50 * KB)}\n${CUT}`);
	});
});

test("web_fetch: the time of the cleaner follows the text that stays, not the page", async () => {
	const line = "203.0.113.7 - - GET /a%2Fb/c%20d?x=%7B1%7D&y=q+r HTTP/1.1 200 512\n";
	const page = line.repeat((10 * KB * KB) / line.length);
	await holding(["hunter2-FAKE-9f8e7d6c5b4a"], async () => {
		await get("/", { clean: cleanStart, send: answers(line) }); // the first call makes the pattern
		const start = process.cpuUsage();
		await get("/", { clean: cleanStart, send: answers(page) });
		const { user } = process.cpuUsage(start);
		assert.ok(user < 300_000, `${user / 1000} ms of work for 10 MB`);
	});
});

test("web_fetch: a hostile page of 10 MB does not block the worker", async () => {
	const start = Date.now();
	for (const path of Object.keys(PAGES).filter((name) => name.startsWith("/slow"))) await get(path);
	assert.ok(Date.now() - start < 30_000);
});

test("web_fetch: what it refuses, with the reason", async () => {
	for (const url of ["file:///etc/hostname", "ftp://127.0.0.1/a", "data:text/plain,a", "blob:http://a/b"]) await refused(url, /only http and https/);
	await refused("no address", /Invalid URL/);
	await refused("/404", /^Error: HTTP 404, the start of the body: BODY$/);
	await refused("/500", /^Error: HTTP 500, the start of the body: BODY$/);
	await refused("/422", /^Error: HTTP 422, the start of the body: {"error":"field q is required"}$/);
	await assert.rejects(get("/long-404"), { message: `HTTP 404, the start of the body: ${"no such page ".repeat(100).slice(0, 300)}` });
	await refused("/image-404", /^Error: HTTP 404, the start of the body: $/);
	await refused("/octet-image", /not text: application\/octet-stream/);
	await refused("/broken", /^Error: the page broke off: UND_ERR_SOCKET$/);
	await refused("/bad-gzip", /^Error: the page broke off: Z_DATA_ERROR$/);
	await refused("/image", /not text: image\/png/);
	await refused("/zip", /not text: application\/zip/);
	await refused("/false-type", /not text: text\/html/);
	for (const path of ["/to-file", "/to-data", "/to-itself"]) await refused(path, /^Error: fetch failed: ./);
	const closed = createServer();
	await new Promise<void>((ready) => closed.listen(0, "127.0.0.1", ready));
	const { port } = closed.address() as AddressInfo;
	await new Promise((ready) => closed.close(ready));
	await refused(`http://127.0.0.1:${port}/`, /^Error: fetch failed: ECONNREFUSED$/);
	await refused("/text", /^Error: no Work there$/, { send: () => Promise.reject(new Error("no Work there")) });
	for (const path of ["/endless-404", "/endless-image"]) {
		await refused(path, /HTTP 404|not text/);
		await until(`the end of ${path}`, () => at(path)?.closed);
	}
});

test("web_fetch: the limit and a stop end the request", async () => {
	for (const path of ["/silent", "/stalled"]) {
		await refused(path, /timeout/, { timeout: 0.2 });
		await until(`the limit of ${path}`, () => at(path)?.closed);
		const stop = new AbortController();
		const asked = seen.length;
		const answer = refused(path, /stopped/, { signal: stop.signal });
		await until(path, () => seen.length > asked);
		stop.abort(new Error("stopped"));
		await answer;
		await until(`the stop of ${path}`, () => at(path)?.closed);
	}
	await refused("/stalled-404", /^Error: HTTP 404/, { timeout: 0.2 });
	for (const reason of ["by hand", null]) {
		const path = "/silent";
		const stop = new AbortController();
		const asked = seen.length;
		const answer = get(path, { signal: stop.signal }).then(() => "no error", (error: unknown) => error);
		await until(path, () => seen.length > asked);
		stop.abort(reason);
		assert.equal(await answer, reason);
	}
});

test("web_fetch: 30 seconds, if the model gives no limit", async (t) => {
	const limit = t.mock.method(AbortSignal, "timeout");
	await get("/text");
	await get("/text", { timeout: 120 });
	assert.deepEqual(limit.mock.calls.map((call) => call.arguments), [[30_000], [120_000]]);
});

test("web_fetch on Roam: the agent reads a page, `intent` and `acm` do their work", async () => {
	const i = "Read the page";
	const calls: Record<string, string | number>[] = [
		{ url: `${site}/html`, i },
		{ url: `${site}/twelve` },
		{ url: "file:///etc/hostname" },
		{ url: `${site}/404` },
		{ url: `${site}/text?long`, timeout: 121 },
	];
	const x = await open([callsAnswer(calls.map((args) => ({ tool: "web_fetch", args }))), "done"]);
	try {
		await x.say("start");
		const [{ tools }] = x.requests();
		assert.deepEqual(Object.keys(tools.find(({ name }) => name === "web_fetch")?.parameters.properties), ["i", "url", "timeout"]);
		const results = await x.results();
		const has = (isError: boolean, text: RegExp) => assert.ok(results.some((result) => result.isError === isError && text.test(textOf(result))), `${text}: ${JSON.stringify(results).slice(0, 3000)}`);
		has(false, /^Title\nHead\nOne bold/);
		has(false, /^(0123456789){1200}$/);
		has(true, /only http and https/);
		has(true, /HTTP 404/);
		has(true, /120/);
		assert.equal(at("/text?long"), undefined);
		const shown = x.requests().at(-1)?.messages.map(textOf) ?? [];
		assert.ok(shown.some((text) => /^(0123456789){100}\n\[acm: the first 1000 of 12000/.test(text)));
	} finally {
		await x.close();
	}
});

test("web_fetch on Roam: the model gets 1 line about a cut, also when acm shortens the text", async () => {
	const pages = ["/long", "/lines", "/late", "/ten-mb-and-1", "/fifty", "/short-lines"];
	const x = await open([callsAnswer(pages.map((path) => ({ tool: "web_fetch", args: { url: site + path, i: "Read" } }))), "done"]);
	try {
		await x.say("start");
		const told = (message: object) => textOf(message).match(/^.*(web_fetch: cut|truncated).*$/gim) ?? [];
		const results = await x.results();
		// They come in any order.
		const seen = results.map((result) => JSON.stringify([result.content[0].text.length, ...told(result)])).sort();
		const wanted = [[25 * KB, 1], [50 * KB, 1], [`A\n${OPEN}`.length, 1], [1, 1], [50 * KB, 0], [40 * KB, 0]];
		assert.deepEqual(seen, wanted.map(([length, lines]) => JSON.stringify([length, ...(lines ? [`[warn] ${CUT}`] : [])])).sort());
		assert.deepEqual(x.requests().at(-1)?.messages.filter(({ role }) => role === "toolResult").map(told).sort(), results.map(told).sort());
	} finally {
		await x.close();
	}
});

test("web_fetch on Roam: a stop of the run ends the request", async () => {
	const x = await open([callAnswer("web_fetch", { url: `${site}/silent` }), "after"]);
	try {
		const [place, before] = [await x.branch(), seen.length];
		await place.submit("start", "followUp", randomUUID());
		const asked = await until("the request", () => seen[before]);
		await place.abort();
		await until("the end of the request", () => asked.closed);
		await x.say("next");
	} finally {
		await x.close();
	}
});
