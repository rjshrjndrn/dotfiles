import assert from "node:assert/strict";
import { test } from "node:test";
import { find, modelRows } from "../src/actions.mjs";

const info = (from, model, name = model) => ({ provider: `id-${from}`, from, model, name });
const label = (row) => row[0];

test("the rows of /model: provider and model, clean, and no 2 rows are equal", () => {
	const models = [info("Work", "a-1", "A 1"), info("Home\x1b[2J", "a-1", "A\n1"), info("Work", "a-1b", "A 1")];
	const rows = modelRows(models);
	assert.deepEqual(rows.map(label), ["Work: A 1", "Home: A 1", "Work: A 1 (2)"]);
	assert.deepEqual(rows.map(([, value]) => value), models);
	assert.deepEqual(modelRows([]), []);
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
