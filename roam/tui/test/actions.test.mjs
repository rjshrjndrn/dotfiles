import assert from "node:assert/strict";
import { test } from "node:test";
import { find, modelRows, sessionRows } from "../src/actions.mjs";

const info = (from, model, name = model) => ({ provider: `id-${from}`, from, model, name });
const label = (row) => row[0];

test("the rows of /model: provider and model, clean, and no 2 rows are equal", () => {
	const models = [info("Work", "a-1", "A 1"), info("Home\x1b[2J", "a-1", "A\n1"), info("Work", "a-1b", "A 1")];
	const rows = modelRows(models);
	assert.deepEqual(rows.map(label), ["Work: A 1", "Home: A 1", "Work: A 1 (2)"]);
	assert.deepEqual(rows.map(([, value]) => value), models);
	assert.deepEqual(modelRows([]), []);
});
test("the rows of /resume: name and age, clean, the newest first, and no 2 rows are equal", () => {
	const now = 1e12;
	const ages = [["old", 72 * 60], ["a\x1b[2J\nb", 5], ["", 0], ["hours", 90], ["a b", 5.2], ["a day", 47 * 60], ["next", -3]];
	const sessions = ages.map(([name, minutes]) => ({ workspace: `id-${name}`, name, activity: { touchedAt: now - minutes * 60_000 } }));
	const rows = sessionRows(sessions, now);
	assert.deepEqual(rows.map(label), [
		...["next · 0 min ago", "(no name) · 0 min ago", "a b · 5 min ago", "a b · 5 min ago (2)"],
		...["hours · 2 h ago", "a day · 47 h ago", "old · 3 days ago"],
	]);
	assert.deepEqual(rows.map(([, id]) => id).slice(0, 4), ["id-next", "id-", "id-a\x1b[2J\nb", "id-a b"]);
	assert.equal(find(rows, "a b · 5 min ago").length, 1);
	assert.deepEqual(sessionRows([]), []);
});
const ROWS = ["Work: Opus 5", "Work: Opus 5 Fast", "Home: Haiku", "high", "xhigh"].map((text) => [text, text]);
const FIND = [
	["", 5],
	["opus", 2],
	["OPUS work", 2],
	["fast opus", 1],
	["home:", 1],
	["work: opus 5", 1], // the whole of 1 row
	["high", 1],
	["hig", 2],
	["opus home", 0],
	[".*", 0],
];
for (const [words, count] of FIND)
	test(`find "${words}": ${count} rows`, () => assert.equal(find(ROWS, words).length, count));
