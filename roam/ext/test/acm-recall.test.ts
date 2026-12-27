// acm_recall: finds old text of this branch by key words, and reads 1 entry of it.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { callAnswer, callsAnswer } from "@earendil-works/pi-roam/v1/testing";
import { TREE } from "../../tui/test/fixture.ts";
import * as search from "../../../pi/.pi/agent/acm-lib/session-search.ts";
import { recall } from "../src/acm-recall.ts";
import { copyOfExt, EXT, open, SPAWN, textOf, until } from "./open.ts";
import { project } from "./project.ts";
import { secretsOf } from "./secrets.ts";

const HOUR = 3_600_000;
const VALUE = "hunter2-FAKE-9f8e7d6c5b4a";

type Args = { query?: string; session?: string; note?: string; id?: number; pattern?: string; offset?: number; limit?: number };
type Part = { type: string; [key: string]: unknown };
const text = (text: string): Part => ({ type: "text", text });
const call = (name: string, args: object, id = "c1"): Part => ({ type: "toolCall", id, name, arguments: args });
const entry = (id: number, role: string, content: string | Part[], more: object = {}, kind = role === "user" ? "pi.harness.input" : `pi.${role}`) =>
	({ id, kind, model: [{ role, content, timestamp: Date.now() - HOUR, ...more }] });
const result = (id: number, toolName: string, content: string, toolCallId = "c1", more: object = {}) => entry(id, "toolResult", [text(content)], { toolName, toolCallId, ...more });

type Pi = { cwd?: string; ms?: number; signal?: AbortSignal };
/** The answer of the tool for a branch with these entries, 2 on each page. */
async function ask(entries: { id: number }[], args: Args, clean = (text: string) => text, dir?: string, notes?: Parameters<typeof recall>[3], { cwd, ms, signal }: Pi = {}) {
	const { execute } = recall(clean, () => dir, search, notes, async () => cwd, ms) as unknown as { execute: (...args: object[]) => Promise<{ output: Part[]; isError?: boolean }> };
	const scanEntries = async ({ minEntryId = 0, maxEntryId = Infinity, order }: { minEntryId?: number; maxEntryId?: number; order?: string }, _limit: number, from = 0) => {
		const found = entries.filter(({ id }) => id >= minEntryId && id <= maxEntryId);
		if (order !== "ascending") found.reverse();
		return { items: found.slice(from, from + 2), next: from + 2 < found.length ? from + 2 : undefined };
	};
	return textOf({ content: (await execute(args, { conversationId: 1, commit: (work: (tx: object) => unknown) => work({ scanEntries }) }, { abortSignal: signal })).output });
}

test("acm_recall: the order is the order of scoreHit, and the answer has the form of the spec", async () => {
	const day = 24 * HOUR;
	const entries = [
		entry(3, "user", [text('<sender kind="person" person="1" name="Zebra"/>'), text("Where is the zebra?")], { timestamp: Date.now() - 3 * day }),
		entry(4, "assistant", [{ type: "thinking", thinking: "zebra zebra" }, text("I look."), call("bash", { command: "make zebra" })], { timestamp: Date.now() - 2 * HOUR }),
		result(5, "bash", "one\na zebra\nthree", "c1", { timestamp: Date.now() - 2 * HOUR }),
		entry(6, "assistant", [text("No animal here."), call("read", { path: "a.md" })]),
		// A provider can use the id of a call again.
		result(7, "read", "ZEBRA here\n\nand a zebra there"),
	];
	const now = Date.now();
	const scores = [[3, "Where is the zebra?", "user", ""], [4, 'I look.\ncall bash {"command":"make zebra"}', "assistant", ""], [5, "one\na zebra\nthree", "toolResult", "bash"], [7, "ZEBRA here\n\nand a zebra there", "toolResult", "read"]] as const;
	const times = new Map(entries.map(({ id, model }) => [id, model[0].timestamp]));
	const order = scores.map(([id, text, role, tool]) => ({ id, score: search.scoreHit("zebra", text, role, tool, times.get(id) ?? 0, now) })).sort((a, b) => b.score - a.score);
	// The number is the place of the text, for a call with `offset`.
	const rows: Record<number, string> = {
		3: "user | 3 d ago\n   0: Where is the zebra?",
		4: 'assistant | 2 h ago\n   8: call bash {"command":"make zebra"}',
		5: 'bash {"command":"make zebra"} | 2 h ago\n   4: a zebra',
		7: 'read {"path":"a.md"} | 1 h ago\n   0: ZEBRA here\n   12: and a zebra there',
	};
	const shown = order.map(({ id }, at) => `#${at + 1} this session | id ${id} | ${rows[id]}`);
	assert.equal(await ask(entries, { query: " Zebra " }), ["[acm recall] 4 matches in 1 session, top 4:", ...shown, `Read: acm_recall({"id":${order[0].id}})`].join("\n"));
	assert.notDeepEqual(order.map(({ id }) => id), order.map(({ id }) => id).sort(), "the order of the ids would also pass");
});

test("acm_recall: at most 8900 characters, 5 entries and 3 places of each; the last line is the read line", async () => {
	const long = `${"x".repeat(1200)} needle ${"y".repeat(300)}\n`.repeat(40);
	const entries = Array.from({ length: 30 }, (_, at) => [entry(2 * at + 1, "assistant", [call("bash", { command: "z".repeat(5000) }, `c${at}`)]), result(2 * at + 2, "bash", long, `c${at}`)]).flat();
	for (const query of ["needle", `needle ${"x".repeat(1100)}`]) {
		const answer = await ask(entries, { query });
		assert.ok(answer.length <= 8900, `${answer.length}`);
		assert.match(answer, /^\[acm recall\] 30 matches in 1 session, top 5:\n/);
		assert.match(answer, /\nRead: acm_recall\(\{"id":\d+\}\)$/);
	}
	const lines = (await ask(entries, { query: "needle" })).split("\n");
	assert.equal(lines.filter((line) => line.startsWith("#")).length, 5);
	assert.equal(lines.filter((line) => line.startsWith("   ")).length, 15);
});

test("acm_recall: what it does not search, and no match", async () => {
	const entries = [
		entry(1, "system", "zebra"),
		entry(2, "assistant", [{ type: "thinking", thinking: "zebra" }, call("acm_recall", { query: "zebra" })]),
		result(3, "acm_recall", "zebra"),
		result(4, "acm_read", "zebra"),
		entry(5, "user", "zebra", {}, "roamtui.ext.acm.ask"),
		{ id: 6, kind: "roamtui.ext.acm.pin", data: { text: "zebra" } },
		entry(7, "user", [text('<sender kind="person" name="zebra"/>'), text("a (b")]),
	];
	assert.equal(await ask(entries, { query: "zebra" }), "[acm recall] No match in the 7 entries of this session. Try other words.");
	assert.match(await ask(entries, { query: "(b" }), /^\[acm recall\] 1 match in 1 session, top 1:\n#1 this session \| id 7 \| user \| 1 h ago\n {3}0: a \(b\nRead: /);
	assert.match(await ask(entries, { query: "  " }), /^\[acm recall\] No match in the 7 entries/);
	assert.match(await ask(entries, {}), /query.*id/);
	// A summary is not the text of the person, and it stays: a copy of a session has no other source.
	const summary = entry(8, "user", [text("<summary>zebra</summary>")], {}, "pi.compaction");
	assert.match(await ask([...entries, summary], { query: "zebra" }), /\n#1 this session \| id 8 \| compaction \| 1 h ago\n/);
	const kept = entry(8, "user", "[user]\nzebra", {}, "roamtui.ext.acm.kept");
	assert.match(await ask([...entries, kept], { query: "zebra" }), /\n#1 this session \| id 8 \| kept \| 1 h ago\n/);
});

test("acm_recall: a hidden value is out before a cut, and each cut is between 2 characters", async () => {
	const clean = (text: string) => text.replaceAll(VALUE, "[sec:K]");
	const entries = [
		entry(1, "assistant", [call("bash", { command: `${"a".repeat(170)} ${VALUE}` })]),
		// 200 characters before the word is inside the value.
		result(2, "bash", `${VALUE}${"b".repeat(190)} word`),
		result(3, "bash", `${"\u{1f600}".repeat(200)}x word \u{1f600}${"\u{1f600}".repeat(200)}`),
	];
	for (const args of [{ query: "word" }, { query: "aaaa" }, { id: 2, offset: 0, limit: 12 }, { id: 2, pattern: "word" }, { id: 1, limit: 205 }]) {
		const answer = await ask(entries, args, clean);
		for (let at = 0; at + 6 <= VALUE.length; at++) assert.ok(!answer.includes(VALUE.slice(at, at + 6)), answer);
		assert.ok(answer.isWellFormed() && answer.includes("[sec:K]"), answer);
	}
});

test("acm_recall: `id` reads each entry with a message", async () => {
	const entries = [entry(1, "user", "a question"), entry(2, "assistant", [text("an answer"), call("acm_pin", { ids: [1] })]), { id: 3, kind: "test.data", data: {} }];
	assert.equal(await ask(entries, { id: 1 }), "[characters 0 to 10 of 10]\na question");
	assert.equal(await ask(entries, { id: 2, pattern: "acm_pin" }), '10: call acm_pin {"ids":[1]}');
	for (const id of [3, 4]) assert.equal(await ask(entries, { id }), `This branch has no entry ${id} with a message.`);
});

test("acm_recall: a range, plain text, and an id that is no entry", async () => {
	const line = (n: number) => `line ${n} ${"x".repeat(90)}`;
	const text = `${Array.from({ length: 200 }, (_, at) => `${line(at + 1)}\n`).join("")}END a.c (1|2) a.c (1|2)\n`;
	const read = (args: Args) => ask([result(7, "bash", text)], { id: 7, ...args });
	const start = await read({});
	assert.ok(start.length <= 9000 && start.length > 8500);
	assert.ok(start.startsWith(`[characters 0 to 8900 of ${text.length}]\n${line(1)}`), start);
	assert.equal(await read({ offset: 1000, limit: 50 }), `[characters 1000 to 1050 of ${text.length}]\n${text.slice(1000, 1050)}`);
	assert.ok((await read({ offset: 19000 })).endsWith(text.slice(-300)));
	assert.match(await read({ offset: 99999 }), /^\[characters \d+ to \d+ of \d+\]\n$/);
	assert.equal(await read({ pattern: "a.c (1|2)" }), `${text.indexOf("END a.c")}: END a.c (1|2) a.c (1|2)`, "1 time for the 2 places on the line");
	// 7 and 70 to 79; each one starts with its place, for a call with `offset`.
	const seven = await read({ pattern: "line 7" });
	assert.ok(seven.startsWith(`${text.indexOf("line 7 ")}: ${line(7)}\n${text.indexOf("line 70 ")}: line 70 `), seven);
	assert.match(await read({ pattern: "nothing" }), /^No "nothing" in the \d+ characters/);
	assert.match(await read({ pattern: "END A" }), /^No "END A"/, "the large and small letters count here");
	const many = await read({ pattern: "line" });
	assert.ok(many.length <= 9000);
	assert.match(many, /\n\[more: use a longer text\]$/);
	assert.match(await read({ id: 9999 }), /no entry 9999/);
});

test("acm_recall: all parts of an entry together are the original", async () => {
	for (const text of ["", "a"].map((start) => start + "\u{1f600}x\u{1f680}ab".repeat(3000))) {
		const read = (args: Args) => ask([result(7, "read", text)], { id: 7, ...args });
		for (const limit of [undefined, 1001, 1002]) {
			let all = "";
			while (all.length < text.length) {
				const [, from, to, part] = (await read({ offset: all.length, limit })).match(/^\[characters (\d+) to (\d+) of \d+\]\n([^]*)$/) ?? assert.fail("no part");
				assert.deepEqual([Number(from), part], [all.length, text.slice(all.length, Number(to))]);
				assert.ok(part.isWellFormed() && part.length > 0);
				all += part;
			}
			assert.equal(all, text);
		}
		const inside = text.indexOf("\u{1f680}") + 1;
		assert.match(await read({ offset: inside, limit: 2 }), new RegExp(`^\\[characters ${inside - 1} to ${inside + 1} of \\d+\\]\n\u{1f680}$`), "the smallest part");
		// 200 characters before `ab`, and 200 after it, are inside a character.
		const [, from, hit] = (await read({ pattern: "ab" })).split("\n")[1].match(/^(\d+): (.*)$/) ?? assert.fail("no place");
		assert.ok(hit.isWellFormed());
		assert.ok(text.startsWith(hit, Number(from)));
	}
	const { limit } = (recall((text) => text, () => undefined, search).parameters as unknown as { properties: { limit: { minimum: number } } }).properties;
	assert.equal(limit.minimum, 2, "1 could give an empty part for ever");
});

type Session = { rows: { id: number; [key: string]: unknown }[]; owner?: number; at?: number };
const store = (dir: string, name: string) => join(dir, name, "store.sqlite");
const [ENTRIES, CONVERSATIONS] = ["entries", "conversations"].map((name) => `"pi.harness.durable:${name}"`);
const insert = (db: DatabaseSync, rows: Session["rows"], conversation = 1) => {
	const add = db.prepare(`INSERT INTO ${ENTRIES} VALUES (?, ?, ?)`);
	for (const row of rows) add.run(row.id, conversation, JSON.stringify(row));
};
/** A folder with sessions as Roam keeps them, closed. `at`: the age of the file in hours. `owner`: its entries are of a subagent. */
function sessions(t: TestContext, all: Record<string, Session>) {
	const dir = mkdtempSync(join(tmpdir(), "acm-sessions-"));
	t.after(() => rmSync(dir, { recursive: true }));
	for (const [name, { rows, owner = 0, at = 1 }] of Object.entries(all)) {
		mkdirSync(join(dir, name));
		const db = new DatabaseSync(store(dir, name));
		db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE ${ENTRIES} (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT); CREATE TABLE ${CONVERSATIONS} (id INTEGER PRIMARY KEY, owner_conversation_id INTEGER); BEGIN`);
		db.prepare(`INSERT INTO ${CONVERSATIONS} VALUES (1, ?)`).run(owner);
		insert(db, rows);
		db.exec("COMMIT");
		db.close();
		const time = (Date.now() - at * HOUR) / 1000;
		utimesSync(store(dir, name), time, time);
	}
	return dir;
}
const files = (dir: string) => readdirSync(dir, { recursive: true }).sort().map((name) => [name, statSync(join(dir, String(name))).size]);

test("acm_recall: all sources are ranked together; each row names its session", async (t) => {
	// The results of the other sessions have the id of this call too.
	const here = [entry(2, "assistant", [call("bash", { command: "date" })]), entry(3, "user", "a zebra"), result(4, "bash", "no animal")];
	const dir = sessions(t, {
		// The entries of this branch are in its file too.
		own: { rows: [...here, result(9, "bash", "a zebra in a branch")] },
		a: { rows: [result(4, "read", 'zebra "ZEBRA" zebra'), result(5, "acm_recall", "zebra"), entry(6, "user", "zebra", {}, "roamtui.ext.acm.ask")] },
		sub: { rows: [entry(7, "assistant", [call("bash", { command: "ls zebra" })])], owner: 1 },
		none: { rows: [entry(8, "user", "a lion")] },
	});
	const before = files(dir);
	const answer = await ask(here, { query: "zebra" }, undefined, join(dir, "own"));
	assert.match(answer, /^\[acm recall\] 4 matches in 3 sessions, top 4:\n/);
	const now = Date.now();
	const score = (text: string, role: string, tool = "") => search.scoreHit("zebra", text, role, tool, now - HOUR, now);
	const rows = [
		[score("a zebra", "user"), "this session | id 3 | user | 1 h ago", "0: a zebra"],
		[score("a zebra in a branch", "toolResult", "bash"), "session own, other branch | id 9 | bash | 1 h ago", "0: a zebra in a branch"],
		[score('zebra "ZEBRA" zebra', "toolResult", "read"), "session a | id 4 | read | 1 h ago", '0: zebra "ZEBRA" zebra'],
		[score('call bash {"command":"ls zebra"}', "assistant"), "session sub, other conversation | id 7 | assistant | 1 h ago", '0: call bash {"command":"ls zebra"}'],
	] as [number, string, string][];
	const expected = rows.sort(([a], [b]) => b - a).map(([, head, text], at) => `#${at + 1} ${head}\n   ${text}`);
	assert.deepEqual(answer.split("\n").slice(1, -1), expected.join("\n").split("\n"));
	const other = expected.find((row) => !row.includes("this session"))?.match(/session (\w+).*? id (\d+)/) ?? assert.fail(answer);
	assert.equal(answer.split("\n").at(-1), `Read: acm_recall({"id":3}) | acm_recall({"session":"${other[1]}","id":${other[2]}})`);
	assert.equal(await ask(here, { query: "giraffe" }, undefined, join(dir, "own")), "[acm recall] No match in the 3 entries of this session and in 3 other sessions. Try other words.");
	assert.deepEqual(files(dir), before);
});

test("acm_recall: the words in the files of other sessions, as in this one", async (t) => {
	const dir = sessions(t, { own: { rows: [] }, a: { rows: [entry(2, "assistant", [text('100%_ "quoted\\path" caf\u00e9 \u{1f600}\nline'), call("bash", { command: "make" })])] } });
	const has = async (query: string) => (await ask([], { query }, undefined, join(dir, "own"))).includes("session a | id 2 |");
	for (const query of ["100%_", '"quoted', "quoted\\path", "CAF\u00c9", "\u{1f600}", '{"command":"make"}', "none LINE", `line ${"\u00c9".repeat(995)}`, "a ".repeat(498) + "line"]) assert.ok(await has(query), query.slice(0, 30));
	for (const query of ["%", "a%e", "1__%", "timestamp", "nline"]) assert.equal(await has(query), query === "%", query);
});

test("acm_recall: `session` and `id` read 1 entry; a session that is not in the list is no path", async (t) => {
	const long = "a zebra ".repeat(2000);
	const dir = sessions(t, { own: { rows: [entry(5, "user", "mine")] }, a: { rows: [entry(5, "user", long), { id: 6, kind: "test.data" }] } });
	const own = join(dir, "own");
	const read = (args: Args) => ask([], args, undefined, own);
	assert.equal(await read({ session: "a", id: 5, offset: 2, limit: 5 }), `[characters 2 to 7 of ${long.length}]\nzebra`);
	assert.match(await read({ session: "a", id: 5, pattern: "zebra" }), /^0: a zebra a zebra/);
	assert.equal(await read({ session: "own", id: 5 }), "[characters 0 to 4 of 4]\nmine");
	for (const id of [6, 7]) assert.equal(await read({ session: "a", id }), `This session has no entry ${id} with a message.`);
	for (const session of ["../a", "own/../a", `${dir}/a`, "", ".", "..", "gone"]) assert.equal(await read({ session, id: 5 }), "This session is not on this Roam now.", session);
	assert.equal(await ask([], { session: "a", id: 5 }), "This session is not on this Roam now.");
});

test("acm_recall: the newest 50 other sessions only", async (t) => {
	const names = Array.from({ length: 51 }, (_, at) => `s${at}`);
	const dir = sessions(t, { own: { rows: [result(9, "bash", "zebra")], at: 999 }, ...Object.fromEntries(names.map((name, at) => [name, { rows: [entry(1, "user", "zebra")], at: at + 1 }])) });
	mkdirSync(join(dir, "empty"));
	// An open of the oldest one would give the line about the fault.
	writeFileSync(store(dir, "s50"), "no store");
	utimesSync(store(dir, "s50"), 1, 1);
	const answer = await ask([], { query: "zebra" }, undefined, join(dir, "own"));
	assert.match(answer, /^\[acm recall\] 51 matches in 51 sessions, top 5:\n/);
	assert.ok(!answer.includes("not readable"));
	// The new text of an open session is in its other file.
	const db = new DatabaseSync(store(dir, "s49"));
	t.after(() => db.close());
	writeFileSync(store(dir, "s50"), "no store");
	assert.match(await ask([], { query: "zebra" }, undefined, join(dir, "own")), /\nOlder sessions: not readable \(file is not a database\)\.\n/);
});

test("acm_recall: a search tells how many older sessions it did not read", async (t) => {
	const names = Array.from({ length: 52 }, (_, at) => `s${at}`);
	const dir = sessions(t, { own: { rows: [entry(1, "user", "mine")], at: 999 }, ...Object.fromEntries(names.map((name, at) => [name, { rows: [entry(1, "user", at < 50 ? "zebra" : "okapi")], at: at + 1 }])) });
	mkdirSync(join(dir, "empty"));
	const read = (args: Args) => ask([], args, undefined, join(dir, "own"));
	const older = async (query: string) => (await read({ query })).split("\n").filter((line) => line.startsWith("Older sessions: "));
	const line = "Older sessions: the newest 50 of 52 searched.";
	assert.equal(await read({ query: "okapi" }), `[acm recall] No match in the 0 entries of this session and in 50 other sessions. Try other words.\n${line}`);
	assert.deepEqual(await older("zebra"), [line]);
	assert.equal(await read({ session: "s51", id: 1 }), "[characters 0 to 5 of 5]\nokapi", "a read has no line");
	for (const name of ["s0", "s49"]) {
		const [whole, { atime, mtime }] = [readFileSync(store(dir, name)), statSync(store(dir, name))];
		writeFileSync(store(dir, name), "no store");
		utimesSync(store(dir, name), atime, mtime);
		assert.deepEqual(await older("zebra"), ["Older sessions: not readable (file is not a database).", line], name);
		writeFileSync(store(dir, name), whole);
		utimesSync(store(dir, name), atime, mtime);
	}
	for (const name of ["s50", "s51"]) rmSync(join(dir, name), { recursive: true });
	assert.deepEqual(await older("zebra"), [], "50 of 50");
});

test("acm_recall: another format of a file gives 1 line, and the own hits stay", async (t) => {
	const dir = sessions(t, { own: { rows: [] }, a: { rows: [entry(1, "user", "zebra")] }, b: { rows: [entry(2, "user", "zebra")] } });
	const db = new DatabaseSync(store(dir, "a"));
	db.exec(`ALTER TABLE ${ENTRIES} RENAME TO other`);
	db.close();
	const before = files(dir);
	const line = "Older sessions: not readable (no such table: pi.harness.durable:entries).";
	const lines = (await ask([entry(3, "user", "zebra")], { query: "zebra" }, undefined, join(dir, "own"))).split("\n");
	assert.deepEqual([lines[0], lines.at(-2)], ["[acm recall] 2 matches in 2 sessions, top 2:", line]);
	assert.match(lines.at(-1) ?? "", /^Read: /);
	assert.ok((await ask([], { query: "lion" }, undefined, join(dir, "own"))).endsWith(`Try other words.\n${line}`));
	assert.equal(await ask([], { session: "a", id: 1 }, undefined, join(dir, "own")), line);
	assert.deepEqual(files(dir), before);
});

test("acm_recall: a session that opens during the read is read again", async (t) => {
	for (const [change, close, expected] of [
		["", false, /2 matches in 1 session, /],
		["", true, /2 matches in 1 session, /],
		[`ALTER TABLE ${CONVERSATIONS} RENAME TO other`, true, /No match .*\nOlder sessions: not readable \(no such table: /],
	] as const) {
		const dir = sessions(t, { own: { rows: [] }, a: { rows: [entry(1, "user", "zebra")] } });
		let db: DatabaseSync | undefined;
		const { prepare } = DatabaseSync.prototype;
		const mock = t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
			const statement = prepare.call(this, sql);
			if (!db && this.location()?.endsWith("/a/store.sqlite")) {
				db = new DatabaseSync(store(dir, "a"));
				insert(db, [entry(2, "user", "a new zebra")]);
				db.exec(change);
				if (close) db.close();
			}
			return statement;
		});
		assert.match(await ask([], { query: "zebra" }, undefined, join(dir, "own")), expected);
		mock.mock.restore();
		if (!close) db?.close();
	}
});

test("acm_recall: the time for 40 other sessions with 20000 entries", async (t) => {
	const rows = (session: number) => Array.from({ length: 500 }, (_, at) => result(at + 1, "bash", `s${session} e${at} ${"lorem ipsum ".repeat(170)}`));
	const dir = sessions(t, { own: { rows: [] }, ...Object.fromEntries(Array.from({ length: 40 }, (_, at) => [`s${at}`, { rows: rows(at) }])) });
	for (const [query, count] of [["e499", 40], ["lorem", 20000], ["nothing", 0]] as const) {
		const from = performance.now();
		const answer = await ask([], { query }, undefined, join(dir, "own"));
		const ms = Math.round(performance.now() - from);
		t.diagnostic(`${ms} ms for ${count} matches in 20000 entries of 2 KB`);
		assert.match(answer, count === 0 ? /No match/ : new RegExp(`^\\[acm recall\\] ${count} matches in 40 sessions, top 5:\n`));
		// The limit is 1 s. The full test run on 4 cores makes it 4 times slower.
		assert.ok(ms < 3000, `${ms} ms`);
	}
});

/** The ports, and a tool that writes 5000 old entries. */
function withFill(t: TestContext) {
	const copy = copyOfExt(t);
	const file = join(copy.plugin, "worker.ts");
	const fill = `{ name: "fill", description: "fill", direct: true, parameters: { type: "object", properties: {} }, execute: async (_args, api, context) => {
		// The cut starts the script of the faux model again.
		if (globalThis.filled) return { output: [] };
		globalThis.filled = true;
		const old = (at) => ({ kind: "test.old", model: [{ role: "user", timestamp: Date.now(), content: "old" + at + " " + "lorem ipsum ".repeat(170) }] });
		for (let page = 0; page < 10; page++) await api.commit(async (tx) => { for (let at = 0; at < 500; at++) await tx.appendEntry(api.conversationId, old(page * 500 + at)); }, context);
		await api.commit((tx) => tx.appendEntry(api.conversationId, { kind: "test.cut", head: "self", model: [{ role: "user", timestamp: Date.now(), content: "cut" }] }), context);
		return { output: [{ type: "text", text: "filled" }] };
	} }`;
	const code = readFileSync(file, "utf8").replace(/^\t+acm: .*$/m, `$&\nfill: (name) => ({ name, tools: [defineTool(${fill} as never)] }) as never,`);
	writeFileSync(file, `import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";\n${code}`);
	return copy.plugin;
}
const answers = async (x: Pick<Awaited<ReturnType<typeof open>>, "results">) => (await x.results()).filter(({ toolName }) => toolName === "acm_recall").map(textOf);

test("acm_recall: text before a compaction, not its own answers, and no shell", async () => {
	const file = join(tmpdir(), `acm-recall-${process.pid}`);
	const queries = ["zebra", `$(touch ${file})`, `\`touch ${file}\``];
	// The script goes on after the first answer again when the compaction is done: the word comes 1 time.
	const command = `mkdir ${file}.once && echo ze''bra`;
	const x = await open([
		"hello",
		callAnswer("bash", { command }),
		callsAnswer(queries.map((query) => ({ tool: "acm_recall", args: { query } }))),
		callAnswer("acm_recall", { query: "zebra" }),
		"done",
	]);
	try {
		await x.say("first");
		await x.say("second");
		const [bash] = await x.results();
		await x.say("long ".repeat(20_000));
		await x.link.compact();
		await until("the compaction", async () => (await x.history()).some(({ kind }) => kind === "pi.compaction"));
		await x.say("go");
		assert.ok(!x.requests().at(-1)?.messages.some((message) => message.role === "toolResult" && textOf(message) === "zebra\n"));
		const found = `[acm recall] 1 match in 1 session, top 1:\n#1 this session | id ${bash.id} | bash ${JSON.stringify({ command })} | 0 min ago\n   0: zebra\nRead: acm_recall({"id":${bash.id}})`;
		const all = await answers(x);
		assert.deepEqual([all.length, all[0], all[3], all[4], all[7]], [8, found, found, found, found]);
		assert.match(all[1], /^\[acm recall\] No match in the \d+ entries/);
		assert.ok(!existsSync(file));
		assert.equal(x.log(), "");
	} finally {
		rmSync(`${file}.once`, { recursive: true, force: true });
		await x.close();
	}
});

test("acm_recall: the text of a branch that the person left has the words `other branch`", async () => {
	const x = await open(["one", "two", callsAnswer(["zebra", "giraffe"].map((query) => ({ tool: "acm_recall", args: { query } }))), "three"], [EXT, TREE]);
	try {
		await x.say("a zebra");
		const early = (await x.history()).at(-1).id;
		await x.say("a giraffe");
		await x.say("look");
		const before = await answers(x);
		assert.equal(before.length, 2);
		for (const answer of before) assert.match(answer, /^\[acm recall\] 1 match /);
		const main = x.link.main();
		const key = await x.link.tree.move({ from: main, at: early });
		await until("the move", () => x.link.main() === key);
		await x.say("on the new branch");
		await x.say("look again");
		const [zebra, giraffe] = await answers(x);
		assert.match(zebra, /^\[acm recall\] 1 match /);
		const { id } = (await x.history(main)).find(({ model }) => JSON.stringify(model ?? "").includes("giraffe"));
		assert.match(giraffe, new RegExp(`^\\[acm recall\\] 1 match in 1 session, top 1:\n#1 session ${x.roam.session}, other branch \\| id ${id} \\| user \\| 0 min ago\n`));
	} finally {
		await x.close();
	}
});

test("acm_recall: a value that the model printed before /cc", async () => {
	// The script cannot know the id of the entry before the start, so it reads each one.
	const ids = Array.from({ length: 30 }, (_, at) => ({ tool: "acm_recall", args: { id: at + 1 } }));
	const x = await open([callAnswer("bash", { command: `echo ${VALUE} zebra` }), "one", callAnswer("acm_recall", { query: "zebra" }), callsAnswer(ids), "two"]);
	const secrets = await secretsOf(x.roam);
	try {
		await x.say("first");
		assert.ok(JSON.stringify(await x.results()).includes(VALUE));
		await secrets.put("K", VALUE);
		await x.say("second");
		const [answer, ...entries] = await answers(x);
		assert.match(answer, /\| bash \{"command":"echo \[sec:K\] zebra"\} \|.*\n {3}0: \[sec:K\] zebra\n/);
		assert.ok(!answer.includes(VALUE));
		const [bash] = await x.results();
		assert.equal(entries.length, ids.length);
		assert.equal(entries[bash.id - 1], "[characters 0 to 14 of 14]\n[sec:K] zebra\n");
	} finally {
		secrets.close();
		await x.close();
	}
});

test("acm_recall: no script calls it, so its answer is never in the result of a script", async () => {
	// The word is not in the script itself.
	const code = `try { return "GOT " + await tools.acm_recall({ query: ["ze", "bra"].join("") }); } catch (error) { return "REFUSED " + error.message; }`;
	const x = await open([callAnswer("codemode", { code }), callAnswer("acm_recall", { query: "zebra" }), "done"]);
	try {
		await x.say("a zebra");
		assert.ok(x.requests()[0].tools.some(({ name }) => name === "acm_recall"), "the model has it");
		const [script] = await x.results();
		assert.match(textOf(script), /REFUSED .*acm_recall/);
		const [answer] = await answers(x);
		assert.match(answer, /^\[acm recall\] 1 match in 1 session, top 1:\n#1 this session \| id \d+ \| user \| 0 min ago\n {3}0: a zebra\nRead: [^\n]*$/);
	} finally {
		await x.close();
	}
});

test("acm_recall: the time for 5000 entries", async (t) => {
	const x = await open([callAnswer("fill", {}), callAnswer("acm_recall", { query: "lorem" }), "end"], [withFill(t)]);
	try {
		await (await x.branch()).submit("go", "followUp", "fill");
		const found = await until("the answer", async () => (await x.results()).find(({ toolName }) => toolName === "acm_recall"));
		t.diagnostic(`${found.durationMs} ms for 5000 entries of 2 KB`);
		assert.match(textOf(found), /^\[acm recall\] 5000 matches in 1 session, top 5:\n/);
	} finally {
		await x.close();
	}
});

test("acm_recall: a session of this Roam from another one: open, closed, removed", async () => {
	const x = await open([callAnswer("bash", { command: `echo ze''bra ${VALUE}` }), callAnswer("codemode", { code: `try { ${SPAWN} } catch { return "a subagent starts no other one"; }` }), "end"]);
	const secrets = await secretsOf(x.roam);
	try {
		const a = await x.roam.make("A");
		const other = await x.on(a);
		await other.say("first");
		const [bash] = await other.results();
		await secrets.put("K", VALUE);
		const { execute } = recall((text) => text.replaceAll(VALUE, "[sec:K]"), () => join(x.roam.dataDir, "workers", x.roam.session), search) as unknown as { execute: (...args: object[]) => Promise<{ output: Part[] }> };
		const scanEntries = async () => ({ items: [] });
		const get = async (args: Args) => textOf({ content: (await execute(args, { conversationId: 1, commit: (work: (tx: object) => unknown) => work({ scanEntries }) }, {})).output });
		const folder = join(x.roam.dataDir, "workers", a);
		const check = async () => {
			const before = files(folder);
			const answer = await get({ query: "zebra" });
			assert.ok(answer.includes(` session ${a} | id ${bash.id} | bash | 0 min ago\n   0: zebra [sec:K]\n`), answer);
			assert.match(answer, new RegExp(` session ${a}, other conversation \\| id \\d+ \\| bash \\|`), "its subagent");
			assert.ok(!answer.includes(VALUE));
			assert.equal(await get({ session: a, id: bash.id }), "[characters 0 to 14 of 14]\nzebra [sec:K]\n");
			assert.deepEqual(files(folder), before);
		};
		assert.ok(existsSync(join(folder, "store.sqlite-wal")), "it is open");
		await check();
		other.link.close();
		await until("the end of its worker", () => !existsSync(join(folder, "store.sqlite-wal")));
		await check();
		await x.roam.remove(a);
		await until("the end of its folder", () => !existsSync(join(folder, "store.sqlite")));
		assert.match(await get({ query: "zebra" }), /No match/);
		assert.equal(await get({ session: a, id: bash.id }), "This session is not on this Roam now.");
	} finally {
		secrets.close();
		await x.close();
	}
});

test("acm_recall: the tool in the worker finds an older session, without a known secret", async () => {
	const x = await open([callAnswer("acm_recall", { query: "zebra" }), "end"]);
	const secrets = await secretsOf(x.roam);
	try {
		const a = await x.roam.make("A");
		const other = await x.on(a);
		await other.say(`a zebra ${VALUE}`);
		await secrets.put("K", VALUE);
		await x.say("look");
		const [answer] = await answers(x);
		assert.match(answer, new RegExp(`\n#\\d session ${a} \\| id \\d+ \\| user \\| 0 min ago\n {3}0: a zebra \\[sec:K\\]\n`));
		assert.ok(!answer.includes(VALUE));
		assert.equal(x.log(), "");
	} finally {
		secrets.close();
		await x.close();
	}
});

const same = (text: string) => text;
const nothing = "[acm recall] No match in the 0 entries of this session. Try other words.";

test("acm_recall: a word of an old project note, and all of its text", async (t) => {
	const { add, use, all } = project(t);
	const long = `The heron is old.\n${"x".repeat(300)}\nIts port is 8080.`;
	const id = await add(long, { days: 200, files: ["b.md", "src/a.c"] });
	for (let at = 0; at < 11; at++) await add(`Note ${at}.`, { days: at });
	const ask12 = (args: Args) => ask([], args, same, undefined, all);
	const full = `${long}\nb.md\nsrc/a.c`;
	const read = `Read: acm_recall({"note":"${id}"})`;
	assert.equal(await ask12({ query: "Heron port" }), [nothing, "Project notes, 1 match, top 1:", `note ${id} | b.md, src/a.c | 200 d ago`, "   0: The heron is old.", `   ${long.indexOf("Its")}: Its port is 8080.`, read].join("\n"));
	assert.equal(await ask12({ note: id }), `[characters 0 to ${full.length} of ${full.length}]\n${full}`);
	assert.equal(await ask12({ note: id, offset: 4, limit: 5 }), `[characters 4 to 9 of ${full.length}]\nheron`);
	assert.equal(await ask12({ note: id, pattern: "8080" }), `${long.indexOf("Its")}: Its port is 8080.`);
	await use("acm_forget", { ids: [id], confirm: true });
	assert.equal(await ask12({ query: "heron" }), nothing);
	assert.equal(await ask12({ note: id }), `No note ${id}. A deleted note is gone.`);
});

test("acm_recall: an old note is not behind new results; a tool event of pi is no note", async (t) => {
	const { add, sql, all } = project(t);
	const id = await add("The heron.", { days: 200 });
	const event = await add("An edit of the heron.");
	sql("UPDATE nodes SET event_type = 'edit' WHERE id = ?", event);
	const answer = await ask(Array.from({ length: 6 }, (_, at) => result(at + 1, "bash", `heron ${at}`)), { query: "heron" }, same, undefined, all);
	assert.match(answer, /^\[acm recall\] 6 matches in 1 session, top 5:\n#1 /);
	assert.ok(answer.includes(`\n#5 `) && answer.endsWith(`\nRead: acm_recall({"id":${/id (\d)/.exec(answer)?.[1]}}) | acm_recall({"note":"${id}"})`), answer);
	assert.ok(answer.includes(`\nProject notes, 1 match, top 1:\nnote ${id} | 200 d ago\n   0: The heron.\n`), answer);
	assert.ok(!answer.includes(event));
});

test("acm_recall: the words of a note: its files, and a capital letter that is not ASCII", async (t) => {
	const { add, sql, all } = project(t);
	const file = await add("Look there.", { files: ["src/heron.ts"] });
	const capital = await add("\u00c4rger mit dem Port.");
	const short = await add("Only the first words.");
	sql("UPDATE nodes SET summary = '' WHERE id = ?", short);
	for (const [query, id] of [["heron", file], ["\u00e4rger", capital], ["first", short]]) {
		const answer = await ask([], { query }, same, undefined, all);
		assert.ok(answer.includes(`Project notes, 1 match, top 1:\nnote ${id} | `), answer);
	}
});

test("acm_recall: 3 notes at most, the best first, and they stay whole in a full answer", async (t) => {
	const { add, all } = project(t);
	const ids = [];
	for (const [at, days] of [40, 10, 30, 0, 20].entries()) ids.push(await add(`${"y".repeat(250)} heron ${"y".repeat(250)}\n`.repeat(4) + at, { days, files: [`${"d".repeat(300)}.ts`] }));
	const noteRows = (answer: string) => [...answer.matchAll(/^note (\S+) \| .{200} \| \d+ (min|d) ago$/gm)].map(([, id]) => id);
	const alone = await ask([], { query: "heron" }, same, undefined, all);
	assert.match(alone, /\nProject notes, 5 matches, top 3:\n/);
	assert.deepEqual(noteRows(alone), [ids[3], ids[1], ids[4]]);

	const entries = Array.from({ length: 5 }, (_, at) => result(at + 1, "bash", `${"z".repeat(250)} heron ${"z".repeat(250)}\n`.repeat(4)));
	const both = await ask(entries, { query: "heron" }, same, undefined, all);
	assert.ok(both.length <= 8900 && both.length > 8800, `${both.length}`);
	assert.ok(both.includes(alone.slice(alone.indexOf("\nProject notes"), alone.indexOf("\nRead:"))), "the same note rows");
	assert.match(both.split("\n").at(-1) as string, /^Read: acm_recall\({"id":\d}\) \| acm_recall\({"note":"\S+"}\)$/);

	const word = "w".repeat(1000);
	for (let at = 0; at < 3; at++) await add(`${"y".repeat(250)}${word}${"y".repeat(250)}\n`.repeat(4) + at);
	const large = await ask([result(1, "bash", `${word}\n`.repeat(9))], { query: word }, same, undefined, all);
	assert.ok(large.length <= 8900, `${large.length}`);
	assert.equal(large.match(/^note /gm)?.length, 3);
	assert.match(large, /\nRead: .*"note"[^\n]*$/);
});

test("acm_recall: a note whose time is over is there until garbage collection", async (t) => {
	const { add, use, all } = project(t);
	const id = await add("The heron.", { ttlDays: 0 });
	assert.ok((await ask([], { query: "heron" }, same, undefined, all)).includes(id));
	await use("acm_collect_garbage", { apply: true });
	assert.equal(await ask([], { query: "heron" }, same, undefined, all), nothing);
});

test("acm_recall: a hidden value in a note is out before each cut", async (t) => {
	const { add, all } = project(t);
	const clean = (text: string) => text.replaceAll(VALUE, "[sec:K]");
	const id = await add(`${VALUE}${"b".repeat(190)} heron ${"b".repeat(190)}${VALUE}`, { files: [`${"d".repeat(190)}${VALUE}`] });
	for (const args of [{ query: "heron" }, { note: id }, { note: id, offset: 3 }, { note: id, pattern: "heron" }]) {
		const answer = await ask([], args, clean, undefined, all);
		assert.match(answer, /\[sec:K/, JSON.stringify(args));
		for (let at = 0; at + 6 <= VALUE.length; at++) assert.ok(!answer.includes(VALUE.slice(at, at + 6)), answer);
	}
});

test("acm_recall: a place without notes: no new line for a query, and the reason for a read", async (t) => {
	for (const [options, reason] of [[{ git: false }, "the folder is not in a git repository"], [{ env: "ssh:other" }, "the folder is on another machine"]] as const) {
		const { all } = project(t, options);
		assert.equal(await ask([], { query: "heron" }, same, undefined, all), nothing);
		assert.equal(await ask([], { note: "x" }, same, undefined, all), `[acm] Project notes are not available here: ${reason}.`);
	}
});

test("acm_recall: a broken or locked file of notes gives 1 line, and the other hits stay", async (t) => {
	const { add, all, file, root } = project(t);
	await add("The heron.");
	const query = () => ask([result(1, "bash", "a heron")], { query: "heron" }, same, undefined, all);
	const good = await query();
	const own = good.slice(0, good.indexOf("\nProject notes"));
	assert.match(own, /\n {3}0: a heron$/);

	const lock = new DatabaseSync(file);
	lock.exec("BEGIN EXCLUSIVE");
	const from = Date.now();
	const locked = await query();
	t.diagnostic(`1 query during a lock that does not end: ${(Date.now() - from) / 1000} s`);
	lock.exec("COMMIT");
	lock.close();
	const line = `Project notes: not readable (${file} is locked or broken).`;
	assert.equal(locked, `${own}\n${line}\nRead: acm_recall({"id":1})`);
	assert.equal(await query(), good);

	rmSync(join(root, ".pi"), { recursive: true });
	mkdirSync(join(root, ".pi"));
	writeFileSync(file, "no database ".repeat(1000));
	assert.equal(await query(), locked);
	assert.equal(await ask([], { note: "x" }, same, undefined, all), line);
});

test("acm_recall: the time for 200 notes", async (t) => {
	const { add, all } = project(t);
	for (let at = 0; at < 200; at++) await add(`Heron ${at} ${"text ".repeat(100)}`);
	const time = async (notes?: typeof all) => {
		const times = [];
		for (let run = 0; run < 9; run++) {
			const from = performance.now();
			await ask([], { query: "heron" }, same, undefined, notes);
			times.push(performance.now() - from);
		}
		return times.sort((a, b) => a - b)[4];
	};
	const [without, more] = [await time(), await time(all)];
	t.diagnostic(`without notes ${without.toFixed(1)} ms, with 200 notes ${more.toFixed(1)} ms`);
	// Alone it is 10 ms, and the limit is 50 ms. The full test run on 4 cores makes it 10 times slower.
	assert.ok(more - without < 500, `${more - without} ms more`);
});

const DAY = 24 * HOUR;
const CWD = "/work/my.app";
/** A line of a pi file, `days` old. */
const said = (role: string, content: string | Part[], days = 0, more: object = {}) =>
	({ type: "message", id: "a1", parentId: null, timestamp: new Date(Date.now() - days * DAY).toISOString(), message: { role, content, ...more } });
const read = (content: string, days = 0, toolName = "read") => said("toolResult", [text(content)], days, { toolName });
/** Asks a branch that has `entries` and the pi files of `CWD`. */
const withPi = (args: Args, entries: { id: number }[] = [], more: Pi = {}, clean = same) => ask(entries, args, clean, undefined, undefined, { cwd: CWD, ...more });

/** A temporary home with pi's files for a folder: the first one is the newest. */
function piFiles(t: TestContext, files: Record<string, object[]>, cwd = CWD, home = mkdtempSync(join(tmpdir(), "acm-pi-"))) {
	const { HOME, PATH } = process.env;
	t.after(() => {
		Object.assign(process.env, { HOME, PATH });
		rmSync(home, { recursive: true, force: true });
	});
	process.env.HOME = home;
	const folder = join(home, ".pi/agent/sessions", `--${cwd.slice(1).replaceAll("/", "-")}--`);
	mkdirSync(folder, { recursive: true });
	for (const [at, [name, lines]] of Object.entries(files).entries()) {
		writeFileSync(join(folder, name), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
		const time = Date.now() / 1000 - at * 60;
		utimesSync(join(folder, name), time, time);
	}
	return { home, folder };
}

/** Puts a script in place of `rg`. `path`: the folders after it. */
function otherRg(home: string, script: string, path = "") {
	writeFileSync(join(home, "rg"), `#!/bin/sh\n${script}\n`);
	chmodSync(join(home, "rg"), 0o755);
	process.env.PATH = `${home}:${path}`;
}

/** An `rg` that gives `output` and does not end. */
function slowRg(home: string, output: object[] = []) {
	writeFileSync(join(home, "output"), output.map((line) => `${JSON.stringify(line)}\n`).join(""));
	otherRg(home, `echo $$ >${home}/new\nmv ${home}/new ${home}/pid\ncat ${home}/output\nexec sleep 60`, process.env.PATH);
	const pid = () => existsSync(join(home, "pid")) && readFileSync(join(home, "pid"), "utf8").trim();
	return { started: () => until("the start of rg", pid), dead: () => until("the end of rg", () => pid() && !existsSync(`/proc/${pid()}`), 2000) };
}

test("acm_recall: a word deep in an old pi session, and the text around it", async (t) => {
	const deep = `${"x ".repeat(2500)}A Heron has port 8080.\nThe end.`;
	// Some readers also end a line at the character in line 3.
	piFiles(t, { "a.jsonl": [{ type: "session", version: 3, cwd: CWD }, said("user", "Hello."), said("user", "one\u2028two"), read(deep, 40)] });
	const place = `4802: ${deep.slice(4802, 5022)}`;
	assert.equal(await withPi({ query: "heron" }), `[acm recall] 1 match in 1 session, top 1:\n#1 pi a.jsonl | id 4 | read | 40 d ago\n   ${place}\nRead: acm_recall({"session":"pi:a.jsonl","id":4})`);
	assert.equal(await withPi({ session: "pi:a.jsonl", id: 4, pattern: "Heron" }), place);
	assert.equal(await withPi({ session: "pi:a.jsonl", id: 4, offset: 5000, limit: 7 }), `[characters 5000 to 5007 of ${deep.length}]\nA Heron`);
	assert.equal(await withPi({ session: "pi:a.jsonl", id: 3 }), "[characters 0 to 7 of 7]\none\u2028two");
});

test("acm_recall: in a pi file, no hit in thinking, calls, images, other roles and the tools of acm", async (t) => {
	const hidden = said("assistant", [{ type: "thinking", thinking: "heron" }, call("bash", { command: "heron" }), text("Done.")]);
	piFiles(t, { "a.jsonl": [hidden, said("user", [{ type: "image", data: "heron", mimeType: "heron" }, text("See.")]), read("a heron", 0, "acm_recall"), said("custom", "a heron"), { type: "compaction", summary: "a heron" }] });
	assert.equal(await withPi({ query: "heron" }), nothing);
	assert.equal(await withPi({ session: "pi:a.jsonl", id: 1 }), "[characters 0 to 5 of 5]\nDone.");
	for (const id of [5, 9]) assert.equal(await withPi({ session: "pi:a.jsonl", id }), `This session has no entry ${id} with a message.`);
});

test("acm_recall: each word is only text for the search in pi files", async (t) => {
	const { home } = piFiles(t, {});
	const made = join(home, "made");
	const words = ["open(file", 'say("x")', "a\\b", "-e", "--files", "$(touch", "`touch", "ÄRGER", ".*"];
	piFiles(t, { "a.jsonl": words.map((word) => said("user", `The ${word.toLowerCase()} here.`)) }, CWD, home);
	for (const [at, word] of words.entries()) {
		const answer = await withPi({ query: word });
		assert.ok(answer.includes(` pi a.jsonl | id ${at + 1} | user | 0 min ago\n`), `${word}: ${answer}`);
	}
	await withPi({ query: `$(touch ${made}) \`touch ${made}\`` });
	assert.equal(existsSync(made), false);
});

test("acm_recall: a hidden value in a pi file is out before each cut", async (t) => {
	const clean = (text: string) => text.replaceAll(VALUE, "[sec:K]");
	// The text around the word starts and ends in a value.
	piFiles(t, { "a.jsonl": [read(`${VALUE}${"x".repeat(190)} heron ${"y".repeat(190)}${VALUE}`)] });
	const entry = { session: "pi:a.jsonl", id: 1 };
	for (const args of [{ query: "heron" }, entry, { ...entry, pattern: "heron" }, { ...entry, limit: 10 }]) {
		const answer = await withPi(args, [], {}, clean);
		assert.match(answer, /sec:K/);
		for (const part of [VALUE.slice(0, 8), VALUE.slice(-8)]) assert.ok(!answer.includes(part), answer);
	}
});

test("acm_recall: a word in the oldest of 60 pi files; a line without a time has the time of its file", async (t) => {
	const { timestamp: _, ...old } = said("user", "a heron");
	const files = Array.from({ length: 59 }, (_, at) => [`${at}.jsonl`, [said("user", "Nothing.")]]);
	const { folder } = piFiles(t, { ...Object.fromEntries(files), "old.jsonl": [old] });
	const time = Date.now() / 1000 - 9.5 * 86_400;
	utimesSync(join(folder, "old.jsonl"), time, time);
	assert.equal(await withPi({ query: "heron" }), '[acm recall] 1 match in 1 session, top 1:\n#1 pi old.jsonl | id 1 | user | 9 d ago\n   0: a heron\nRead: acm_recall({"session":"pi:old.jsonl","id":1})');
});

test("acm_recall: after the time limit the answer says so, the hits stay, and rg is dead", async (t) => {
	const heron = said("user", "a heron");
	const { home } = piFiles(t, { "1.jsonl": [], "2.jsonl": [], "3.jsonl": [heron], "4.jsonl": [] });
	const line = (newest: number) => `\nOld pi files: stopped after 3 s, at least the newest ${newest} of 4 read. Use rarer words.\nRead: `;
	const own = [result(1, "bash", "one heron")];
	assert.ok((await withPi({ query: "heron" }, own, { ms: 0 })).includes(`   0: one heron${line(0)}`));

	const path = { text: "3.jsonl" };
	const rg = slowRg(home, [{ type: "begin", data: { path } }, { type: "match", data: { path, line_number: 1, lines: { text: `${JSON.stringify(heron)}\n` } } }]);
	const answer = await withPi({ query: "heron" }, own, { ms: 1000 });
	await rg.dead();
	assert.match(answer, /^\[acm recall\] 2 matches in 2 sessions, top 2:\n#1 pi 3.jsonl \| id 1 /);
	assert.ok(answer.includes(line(2)), answer);
});

test("acm_recall: a stop by the person ends rg", async (t) => {
	const { home } = piFiles(t, { "a.jsonl": [said("user", "a heron")] });
	const rg = slowRg(home);
	const stop = new AbortController();
	const answer = withPi({ query: "heron" }, [], { ms: 60_000, signal: stop.signal });
	await rg.started();
	stop.abort();
	// First this: the answer also comes when rg ends alone.
	await rg.dead();
	await answer;
});

test("acm_recall: without pi files there is no line; an error of rg gives 1 line, and the other hits stay", async (t) => {
	const query = (cwd?: string) => withPi({ query: "heron" }, [result(1, "bash", "one heron")], { cwd });
	const own = await query(undefined);
	const { home, folder } = piFiles(t, {});
	mkdirSync(join(folder, "sub.jsonl"));
	writeFileSync(join(folder, "sub.jsonl/b.jsonl"), JSON.stringify(said("user", "a heron")));
	assert.equal(await query(CWD), own);
	assert.equal(await query("/no/folder"), own);
	const here = project(t);
	assert.equal(await here.folder(), here.root);
	assert.equal(await project(t, { env: "ssh:other" }).folder(), undefined);

	piFiles(t, { "a.jsonl": [said("user", "a heron")] }, CWD, home);
	const fault = (why: string) => own.replace("\nRead:", `\nOld pi files: not readable (${why}).\nRead:`);
	otherRg(home, "echo 'rg: a.jsonl: broken' >&2\nexit 2");
	assert.equal(await query(CWD), fault("rg: a.jsonl: broken"));
	otherRg(home, "kill -9 $$");
	assert.equal(await query(CWD), fault("rg was stopped"));
	process.env.PATH = "/nowhere";
	assert.equal(await query(CWD), fault("spawn rg ENOENT"));
});

test("acm_recall: only the name of a file in pi's folder opens a pi session", async (t) => {
	const { folder } = piFiles(t, { "a.jsonl": [said("user", "a heron")], "b.txt": [said("user", "a heron")] });
	writeFileSync(join(folder, "../x.jsonl"), JSON.stringify(said("user", "a heron")));
	const none = "This pi session is not in the pi files of this folder.";
	for (const name of ["../x.jsonl", "b.txt", "c.jsonl", ""]) assert.equal(await withPi({ session: `pi:${name}`, id: 1 }), none);
	assert.equal(await withPi({ session: "pi:a.jsonl", id: 1 }, [], { cwd: undefined }), none);
});

test("acm_recall: this session is before a pi session of 60 days, and each kind has its own read", async (t) => {
	piFiles(t, { "a.jsonl": [read("a heron", 60)] });
	const { add, all } = project(t);
	const id = await add("The heron.");
	const dir = sessions(t, { own: { rows: [] }, other: { rows: [result(7, "bash", "a heron")] } });
	const answer = await ask([result(1, "bash", "a heron")], { query: "heron" }, same, join(dir, "own"), all, { cwd: CWD });
	assert.match(answer, /^\[acm recall\] 3 matches in 3 sessions, top 3:\n#1 this session \| id 1 \| bash [^#]*#2 session other \| id 7 [^#]*#3 pi a.jsonl \| id 1 \| read \| 60 d ago\n/);
	assert.ok(answer.endsWith(`Read: acm_recall({"id":1}) | acm_recall({"session":"other","id":7}) | acm_recall({"session":"pi:a.jsonl","id":1}) | acm_recall({"note":"${id}"})`), answer);
});

test("acm_recall: the tool in the worker finds a pi session of its folder, without a known secret", async (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "acm-pi.folder-")));
	t.after(() => rmSync(root, { recursive: true }));
	const { home } = piFiles(t, { "a.jsonl": [said("user", `a zebra ${VALUE}`)] }, root);
	// The worker gets the home of this process.
	assert.equal(process.env.HOME, home);
	const x = await open([callAnswer("acm_recall", { query: "zebra" }), "end"]);
	const { machine } = await x.link.folder();
	const id = await x.roam.make("In a folder", { input: { model: x.roam.model, location: { kind: "folder", location: { machine, folder: root } } } });
	const session = await x.on(id);
	const secrets = await secretsOf({ ...x.roam, session: id });
	try {
		await secrets.put("K", VALUE);
		await session.say("look");
		const [answer] = await answers(session);
		assert.match(answer, /\n#\d pi a\.jsonl \| id 1 \| user \| 0 min ago\n {3}0: a zebra \[sec:K\]\n/);
		assert.equal(x.log(), "");
	} finally {
		secrets.close();
		await x.close();
	}
});
