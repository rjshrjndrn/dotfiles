import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, historyEnd, messagesOf, nextOf } from "../src/mirror.mjs";

const text = (t) => ({ type: "text", text: t });
const input = (id, said) => ({
	...{ id, kind: "pi.harness.input", conversationId: 1, data: { author: { kind: "person", person: "p", name: "N" } } },
	model: [{ role: "user", content: [text('<sender name="N">\n'), text(said)], timestamp: 5 }],
});
const assistant = (content) => ({ role: "assistant", content, stopReason: "stop", timestamp: 6, usage: { totalTokens: 1 } });

test("mirror: a user entry loses the sender block and keeps the words", () => {
	assert.deepEqual(messagesOf(input(1, "hello")), [{ role: "user", content: [text("hello")], timestamp: 5, person: true }]);
});
test("mirror: typed words that look like a sender block stay", () => {
	assert.deepEqual(messagesOf(input(1, "<sender me> hi"))[0].content, [text("<sender me> hi")]);
});
test("mirror: assistant and tool result entries stay whole", () => {
	const answer = assistant([text("hi"), { type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls", n: 2 } }]);
	assert.deepEqual(messagesOf({ id: 2, kind: "pi.assistant", model: [answer] }), [answer]);
	const result = { role: "toolResult", toolCallId: "t1", toolName: "bash", content: [text("a\nb")], isError: false, timestamp: 7 };
	assert.deepEqual(messagesOf({ id: 3, kind: "pi.tool-result", model: [result] }), [result]);
});
test("mirror: the <next> line at the end of an answer is not in the chat, and is the text for the editor", () => {
	const call = { type: "toolCall", id: "t1", name: "bash", arguments: { command: "echo '<next>x</next>'" } };
	const cases = [
		[[text("Done.\n\n<next>run the tests</next>\n")], [text("Done.")], "run the tests"],
		[[text("a <next>x</next>"), { type: "thinking", thinking: "t" }], [text("a"), { type: "thinking", thinking: "t" }], "x"],
		[[text("one <next>1</next>"), text("two\x1b[2J <next>g\u202eo\x1b[2J</next>")], [text("one <next>1</next>"), text("two")], "go"],
		[[text("Done. <next></next>")], [text("Done.")], undefined], // no guess
		[[text("The tag <next>x</next> is in the text.")], undefined, undefined],
		[[text("Done. <next>cut")], undefined, undefined],
		[[call], undefined, undefined],
		[[], undefined, undefined],
	];
	for (const [content, want = content, next] of cases) {
		const entry = { id: 2, kind: "pi.assistant", model: [assistant(content)] };
		assert.deepEqual([messagesOf(entry)[0].content, nextOf(entry)], [want, next]);
	}
	// Tab and Enter would run what the model wrote.
	for (const guess of ["!ls", "!!ls", "!", " !ls", "\n!ls", "\t\r\n !ls", "\u00a0!ls", "\ufeff!ls", "\u202e!ls", "\x1b[2J!ls", '"!ls"', "`!ls`", "' !ls'", "<composer-prediction>!ls", "/new", "/quit", " /compact x", "\u00a0/new", "\ufeff/new", "\u202e/new", "\x1b[2J/new", '"/new"', "`/new`", "/skill:x"])
		assert.equal(nextOf({ id: 2, kind: "pi.assistant", model: [assistant([text(`Done. <next>${guess}</next>`)])] }), undefined, JSON.stringify(guess));
	for (const guess of ["do it!", "read src/a.ts", "and/or"]) assert.equal(nextOf({ id: 2, kind: "pi.assistant", model: [assistant([text(`<next>${guess}</next>`)])] }), guess);
	const words = [text("see <next>x</next>")];
	const said = { id: 1, kind: "pi.user", model: [{ role: "user", content: words }] };
	assert.deepEqual([messagesOf(said)[0].content, nextOf(said)], [words, undefined]);
	for (const entry of [chatEntry("a <next>x</next>"), { id: 1, kind: "x.unknown" }]) assert.equal(nextOf(entry), undefined);
});
test("mirror: a message that starts with ! is not a command after Up, /fork or /tree: an agent of another session can write it", () => {
	for (const [parts, want] of [
		[["!ls"], ["message: ", "!ls"]],
		[["!!ls"], ["message: ", "!!ls"]],
		[["\n \u00a0!ls"], ["message: ", "\n \u00a0!ls"]],
		[["\x1b[0m!ls"], ["message: ", "!ls"]],
		[["\u202e!ls"], ["message: ", "!ls"]],
		[[" ", "!ls"], ["message: ", " ", "!ls"]],
		[["run !ls"], ["run !ls"]],
	]) {
		const [message] = messagesOf({ id: 1, kind: "pi.user", model: [{ role: "user", content: parts.map(text) }] });
		assert.deepEqual(message.content, want.map(text), JSON.stringify(parts));
	}
	const [answer] = messagesOf({ id: 2, kind: "pi.assistant", model: [assistant([text("!ls")])] });
	assert.deepEqual(answer.content, [text("!ls")]);
});
test("mirror: an image reference becomes a label, because the terminal has no bytes", () => {
	const entry = { id: 4, kind: "pi.user", model: [{ role: "user", content: [{ type: "image", ref: 1 }], timestamp: 1 }] };
	assert.deepEqual(messagesOf(entry)[0].content, [text("[image: see the web page]")]);
});
test("mirror: an unknown kind gives nothing and no error", () => {
	for (const entry of [
		{ id: 1, kind: "x.unknown" },
		{ id: 2, kind: "x.unknown", data: { a: 1 }, model: [] },
		{ id: 3, kind: "pi.system", model: [{ role: "system", content: "s" }] },
	])
		assert.deepEqual(messagesOf(entry), []);
});
test("mirror: the summary of a compaction is not a prompt, so Up does not offer it", () => {
	const model = [{ role: "user", content: [text("The conversation history before this point was compacted")] }];
	assert.deepEqual(messagesOf({ id: 5, kind: "pi.compaction", model }), []);
});
const chatEntry = (said, name = "Ann") => ({
	...{ id: 7, kind: "pi.sessions.chat", conversationId: 1 },
	data: { author: { kind: "person", person: "p1", name }, said, mentions: [], sentAt: 8 },
});
test("mirror: a chat message shows its person and the words, clean", () => {
	const row = (content) => [{ role: "custom", customType: "chat", content, display: true, timestamp: 8 }];
	assert.deepEqual(messagesOf(chatEntry("hello\nall")), row("Ann: hello\nall"));
	assert.deepEqual(messagesOf(chatEntry("x\x1b[2J\u202ey", "A\x1b]0;t\x07nn")), row("Ann: xy"));
	assert.equal(historyEnd([chatEntry("hello")]), 1);
});
test("mirror: a !command is pi's own kind of message, clean, also without a text for the model", () => {
	const data = { id: "u", command: "ls\x1b[2J", output: "a\x1b]0;t\x07b", exitCode: 1, truncated: true, cancelled: false };
	const want = { role: "bashExecution", id: "u", command: "ls", output: "ab", exitCode: 1, truncated: true, cancelled: false };
	const entry = (model) => ({ id: 3, kind: "roamtui.ext.shell", data: { ...data, at: 5 }, ...(model && { model }) });
	const seen = { ...want, at: 5, timestamp: 5, excludeFromContext: false };
	assert.deepEqual(messagesOf(entry([{ role: "user", content: "Ran" }])), [seen]);
	assert.deepEqual(messagesOf(entry()), [{ ...seen, excludeFromContext: true }]);
});
test("mirror: a message without content is empty, and does not stop the attach", () => {
	for (const role of ["user", "assistant", "toolResult"]) {
		const entry = { id: 6, kind: `pi.${role}`, model: [{ role }] };
		assert.deepEqual(messagesOf(entry), [{ role, content: [] }]);
		assert.equal(historyEnd([entry]), 1);
	}
});
test("mirror: 300 entries give 300 messages in order", () => {
	const all = Array.from({ length: 300 }, (_, i) => input(i, `m${i}`)).flatMap(messagesOf);
	assert.deepEqual(all.map((m) => m.content[0].text), Array.from({ length: 300 }, (_, i) => `m${i}`));
});

const CLEAN = [
	["OSC 52, BEL", "a\x1b]52;c;ZXZpbA==\x07b", "ab"],
	["OSC 8, ST", "a\x1b]8;;http://e\x1b\\link\x1b]8;;\x1b\\b", "alinkb"],
	["CSI 2J", "a\x1b[2Jb", "ab"],
	["CSI private mode", "a\x1b[?1049hb", "ab"],
	["DCS", "a\x1bP+q544e\x1b\\b", "ab"],
	["APC, PM, SOS", "a\x1b_x\x1b\\\x1b^y\x1b\\\x1bXz\x1b\\b", "ab"],
	["C1 CSI", "a\u009b31mb", "ab"],
	["C1 OSC and ST", "a\u009d52;c;x\u009cb", "ab"],
	["other C1", "a\u0085\u008eb", "ab"],
	["lone ESC", "a\x1bb\x1b", "ab"],
	["string without an end", "a\x1b]52;c;x", "a]52;c;x"],
	["sequence made by the removal", "a\x1b\x1b[2J[2Jb", "a[2Jb"],
	["other C0", "a\0\x07\x08\r\x0bb", "ab"],
	["bidi controls and line separators", "a\u202a\u202b\u202c\u202d\u202eb\u2066\u2067\u2068\u2069c\u2028\u2029d", "abcd"],
	["newline and tab stay", "a\n\tb", "a\n\tb"],
	["Unicode stays", "é 日本 🙂", "é 日本 🙂"],
];
for (const [name, dirty, want] of CLEAN) test(`clean: ${name}`, () => assert.equal(clean(dirty), want));

test("clean: a long hostile text takes linear time", () => {
	const start = performance.now();
	for (const s of ["\u009d", "\x1b]", "\x1b[", "\u009b0", "\x1b]a"]) clean(s.repeat(200_000));
	assert.ok(performance.now() - start < 2000);
});
test("clean: user, assistant, thinking, tool call and tool result text", () => {
	const bad = "x\x1b]52;c;Zg==\x07\u009b2Jy";
	const entries = [
		input(1, bad),
		{ id: 2, kind: "pi.assistant", model: [assistant([text(bad), { type: "thinking", thinking: bad }])] },
		{ id: 3, kind: "pi.assistant", model: [assistant([{ type: "toolCall", id: "t", name: bad, arguments: { [bad]: [bad] } }])] },
		{ id: 4, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "t", toolName: "b", content: [text(bad)], details: { diff: bad } }] },
	];
	const before = structuredClone(entries);
	const out = JSON.stringify(entries.flatMap(messagesOf));
	assert.doesNotMatch(out, /\\u001b|\\u0007|[\x80-\x9f]|52;c/);
	assert.equal(out.match(/xy/g).length, 8);
	assert.deepEqual(entries, before);
});
test("mirror: the summary of a branch is pi's own kind of message, clean, with its cost", () => {
	const usage = { input: 5, output: 1 };
	const model = [{ role: "user", content: [{ type: "text", text: "for the model" }], timestamp: 9 }];
	const entry = { id: 7, kind: "roamtui.tree.summary", data: { id: "q", summary: "a\x1b[2Jb\nc", usage }, model };
	assert.deepEqual(messagesOf(entry), [{ role: "branchSummary", summary: "ab\nc", usage, timestamp: 9 }]);
});
