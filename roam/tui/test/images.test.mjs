// An image from Ctrl+V (../../model/Paste.tla). pi writes it to a file and gives the path to the editor.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { slowTool, requestsOf } from "./fixture.ts";
import { AGAIN, open as openLive } from "./live.mjs";
import { until } from "./terminal.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const notYet = (labels) => `Not sent: Roam does not have ${labels}. Press Enter again to send the text without it.`;

/** `hold()`: the uploads wait for `free`. `puts`: the signal of each upload. `ready(n)`: Roam has n files, and the program knows it. */
async function open(t, script = ["ONE", "TWO", "THREE"], options) {
	let gate;
	let done = 0;
	const puts = [];
	const opened = async (link) => {
		await options?.opened?.(link);
		const { newFile } = link;
		link.newFile = async (name) => {
			const file = await newFile(name);
			const put = async (bytes, signal) => {
				puts.push({ signal, name });
				await gate;
				await file.put(bytes, signal);
				setImmediate(() => done++);
			};
			return { ...file, put };
		};
	};
	const s = await openLive(t, script, { signedIn: true, files: { "a.md": "A" }, ...options, opened });
	/** What pi does at Ctrl+V. */
	const paste = (bytes = PNG) => {
		const path = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
		writeFileSync(path, bytes);
		s.editor.insertTextAtCursor(path);
		assert.equal(existsSync(path), false, "the file of the user is gone at once");
	};
	const keys = (text) => {
		for (const key of text) s.editor.handleInput(key);
	};
	/** Enter in the real editor. */
	const press = () => {
		let sent;
		s.editor.onSubmit = (text) => (sent = s.session.prompt(text));
		const text = s.typed().trim();
		s.type("");
		s.editor.onSubmit(text);
		return sent;
	};
	const hold = () => {
		const { promise, resolve } = Promise.withResolvers();
		gate = promise;
		return () => {
			gate = undefined;
			resolve();
		};
	};
	const mentions = async (session = s.at()) => {
		const history = session === s.roam.session ? await s.peer.history() : [];
		return history.flatMap((entry) => entry.data?.mentions ?? []).map(({ label, outcome }) => [label, outcome]);
	};
	const images = () => requestsOf(s.roam).at(-1).split('"type":"image"').length - 1;
	const ready = (n) => until(`${n} files on Roam`, () => done === n).catch((error) => assert.fail(`${error.message}: ${s.notices}`));
	return Object.assign(s, { paste, keys, press, hold, mentions, images, ready, puts });
}

test("an image goes with its text, at its place: the model gets it", async (t) => {
	const s = await open(t);
	s.keys("look");
	s.paste();
	s.keys("please");
	assert.equal(s.editor.getText(), "look @image 1 please");
	await s.ready(1);
	await s.press();
	assert.deepEqual([await s.onRoam(), await s.mentions(), s.images()], [["look @image 1 please"], [["image 1", "expanded"]], 1]);
	assert.deepEqual([s.notices, s.typed()], [[], ""]);
});

test("2 fast pastes in 1 text: 2 images, each at its place", async (t) => {
	const s = await open(t);
	const free = s.hold();
	s.paste();
	s.paste();
	free();
	await s.ready(2);
	assert.equal(s.typed(), "@image 1 @image 2 ");
	await s.press();
	assert.deepEqual([await s.mentions(), s.images()], [[["image 1", "expanded"], ["image 2", "expanded"]], 2]);
});

test("Enter during the upload: refused 1 time; the second Enter sends the text without the image, and a late answer adds nothing", async (t) => {
	const s = await open(t);
	const free = s.hold();
	s.keys("look");
	s.paste();
	s.keys("please");
	await until("the upload", () => s.puts.length === 1);
	await s.press();
	assert.deepEqual([await s.onRoam(), s.typed(), s.notices], [[], "look @image 1 please", [notYet("@image 1")]]);
	await s.press();
	assert.deepEqual([await s.onRoam(), s.images(), s.puts[0].signal.aborted], [["look  please"], 0, true]);
	free();
	await pause(300);
	s.type("next @image 1"); // as from Up
	await s.press();
	assert.deepEqual([(await s.onRoam()).length, s.typed(), s.count(notYet("@image 1"))], [1, "next @image 1", 2]);
	await s.press();
	assert.deepEqual([(await s.onRoam()).at(-1), await s.mentions()], ["next", []]);
	assert.equal(s.notices.length, 2);
});

test("the image comes after a refused Enter: a notice, and the next Enter sends it", async (t) => {
	const s = await open(t);
	const free = s.hold();
	s.keys("look");
	s.paste();
	await s.press();
	free();
	await s.ready(1);
	assert.equal(s.count("Roam has @image 1 now."), 1, s.notices.join("\n"));
	assert.equal(s.typed().trim(), "look @image 1");
	await s.press();
	assert.deepEqual([await s.mentions(), s.images()], [[["image 1", "expanded"]], 1]);
	s.type("again @image 1"); // the words, not the image
	await s.press();
	assert.equal((await s.onRoam()).length, 1);
});

test("only an image that Roam does not have: no Enter sends an empty text", async (t) => {
	const s = await open(t);
	s.hold();
	s.paste();
	for (let n = 0; n < 3; n++) await s.press();
	assert.deepEqual([await s.onRoam(), s.typed()], [[], "@image 1"]);
});

test("an image whose label the user deleted: its text goes at once", async (t) => {
	const s = await open(t);
	s.hold();
	s.paste();
	s.type("words only");
	await until("the upload", () => s.puts.length === 1);
	await s.press();
	assert.deepEqual([await s.onRoam(), s.notices, s.puts[0].signal.aborted], [["words only"], [], true]);
});

for (const when of ["in the upload", "after it"])
	test(`/new ${when}: the text stays, and no image goes to the other session`, async (t) => {
		const s = await open(t);
		const free = s.hold();
		s.keys("look");
		s.paste();
		await until("the upload", () => s.puts.length === 1);
		if (when === "after it") {
			free();
			await s.ready(1);
		}
		const draft = s.editor.getExpandedText().trim();
		await s.enter("/new");
		s.type(draft);
		free();
		await pause(300);
		await s.press();
		assert.deepEqual([await s.saidIn(s.at()), s.typed(), s.count(notYet("@image 1"))], [[], draft, 1]);
		await s.press();
		assert.deepEqual([await s.saidIn(s.at()), s.images()], [["look"], 0]);
		assert.deepEqual(s.notices.filter((text) => /did not go/.test(text)), []);
	});

test("the label comes again without its image, after /new or after another text: the first Enter tells it again", async (t) => {
	const s = await open(t);
	const free = s.hold();
	s.paste();
	await s.press();
	free();
	await s.ready(1);
	s.type("/name x");
	s.editor.onSubmit = () => {};
	s.editor.onSubmit(s.typed()); // the names go away with the text of the editor
	s.type("one @image 1");
	await s.press();
	assert.equal(s.count(notYet("@image 1")), 2);
	await s.enter("/new");
	s.type("two @image 1");
	await s.press();
	assert.deepEqual([s.count(notYet("@image 1")), await s.saidIn(s.at())], [3, []]);
});

test("a text that comes back from a change has its image", async (t) => {
	const s = await open(t);
	s.live.link.makeSession = () => Promise.reject(new Error("no"));
	s.keys("look");
	s.paste();
	await s.ready(1);
	const change = s.enter("/new");
	await s.press();
	await change;
	assert.equal(s.typed().trim(), "look @image 1");
	await s.press();
	assert.deepEqual([await s.mentions(), s.images()], [[["image 1", "expanded"]], 1]);
});

test("a loss: a ready image stays, one in its upload gives a notice on the new screen", async (t) => {
	const s = await open(t);
	s.paste();
	await s.ready(1);
	s.hold();
	s.paste();
	await until("the upload", () => s.puts.length === 2);
	s.proxy.cut();
	await s.again();
	const why = "@image 2 did not go to Roam: No connection to Roam. Delete it, and paste the image again.";
	await until("the notice", () => s.count(why) === 1).catch(() => assert.fail(s.notices.join("\n")));
	assert.ok(s.notices.indexOf(why) > s.notices.indexOf(AGAIN));
	assert.equal(s.puts[1].signal.aborted, true);
	await s.press();
	await s.press();
	assert.deepEqual([await s.onRoam(), await s.mentions()], [["@image 1"], [["image 1", "expanded"]]]);
});

for (const call of ["the address", "the upload"])
	test(`${call} never comes: it ends after the limit with a notice`, async (t) => {
		let silent = false;
		const opened = (link) => {
			const { newFile } = link;
			link.newFile = async (name) => {
				const never = () => ((link.limit = 2000), new Promise(() => {})); // a good call can take longer
				if (call === "the address") return never();
				return { ...(await newFile(name)), put: (_bytes, signal) => ((silent = signal), never()) };
			};
		};
		const s = await openLive(t, ["ONE"], { signedIn: true, files: { "a.md": "A" }, opened });
		const path = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
		writeFileSync(path, PNG);
		s.editor.insertTextAtCursor(path);
		const why = "@image 1 did not go to Roam: it gave no answer in 2 s. Delete it, and paste the image again.";
		await until("the notice", () => s.count(why) === 1);
		if (call === "the upload") assert.equal(silent.aborted, true);
	});

test("Roam refuses the upload: a notice with its status, and the image does not go", async (t) => {
	const s = await open(t, ["ONE"], { signedIn: false }); // a token of the tests has no place in the list of sign-ins
	s.keys("look");
	s.paste();
	await until("the notice", () => s.count("@image 1 did not go to Roam: its answer was 401. Delete it, and paste the image again.") === 1);
	await s.press();
	await s.press();
	assert.deepEqual([await s.onRoam(), await s.mentions()], [["look"], []]);
});

test("a login page before Roam answers the upload with 200: that is no proof", async (t) => {
	const s = await open(t);
	const free = s.hold();
	s.keys("look");
	s.paste();
	await until("the upload", () => s.puts.length === 1);
	s.proxy.login = true;
	free();
	await until("the notice", () => s.notices.some((text) => text.startsWith("@image 1 did not go to Roam: ")));
	await s.press();
	assert.deepEqual([await s.onRoam(), s.typed()], [[], "look @image 1"]);
});

test("no image goes in the text: too large, a fifth one, no connection, a change of the session", async (t) => {
	const s = await open(t, [slowTool]);
	s.paste(Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]));
	assert.deepEqual([s.typed(), s.notices], ["", ["Not pasted: Roam takes images up to 20 MB."]]);
	for (let n = 0; n < 5; n++) s.paste();
	assert.equal(s.typed(), "@image 1 @image 2 @image 3 @image 4 ");
	assert.equal(s.count("Not pasted: Roam takes 4 images in 1 message."), 1);
	s.type("");
	const change = s.enter("/new");
	s.paste();
	assert.equal(s.count("Not pasted: The session changes now."), 1);
	await change;
	s.proxy.refuse = true;
	s.proxy.cut();
	await s.lost();
	s.paste();
	assert.equal(s.count("Not pasted: No connection to Roam."), 1);
	assert.equal(s.typed(), "");
	s.proxy.refuse = false;
	await s.again();
});

test("a name 2 times in 1 text: the model gets its image 1 time, and the text stays as it is", async (t) => {
	const s = await open(t);
	s.paste();
	s.keys("and again @image 1, please");
	await s.ready(1);
	await s.press();
	assert.deepEqual([await s.onRoam(), await s.mentions(), s.images()], [["@image 1 and again @image 1, please"], [["image 1", "expanded"]], 1]);
});

test("a name 4 times in 1 text is 1 image for the limit", async (t) => {
	const s = await open(t);
	s.paste();
	s.keys("@image 1 @image 1 @image 1 ");
	s.paste();
	assert.deepEqual([s.typed(), s.notices], ["@image 1 @image 1 @image 1 @image 1 @image 2 ", []]);
});

test("a new image does not get a name that is in the text", async (t) => {
	const s = await open(t);
	s.keys("@image 1 of last week, "); // from an older start of the program
	s.paste();
	assert.equal(s.typed(), "@image 1 of last week, @image 2 ");
	await s.ready(1);
	await s.press();
	assert.deepEqual(await s.mentions(), [["image 2", "expanded"]]);
});

test("pi gives the text of the clipboard in the same way: a file that pi did not write now stays here", async (t) => {
	const s = await open(t);
	const own = join(s.dir, "own.png");
	writeFileSync(own, PNG);
	const kinds = {
		"a link": (path) => symlinkSync(own, path),
		"a second name of a file": (path) => linkSync(own, path),
		"not an image": (path) => writeFileSync(path, "words of the user"),
		"an old image": async (path) => (writeFileSync(path, PNG), pause(2500)),
	};
	for (const [what, make] of Object.entries(kinds)) {
		const path = join(tmpdir(), `pi-clipboard-${randomUUID()}.png`);
		t.after(() => rmSync(path, { force: true }));
		await make(path);
		s.type("");
		s.editor.insertTextAtCursor(path);
		assert.deepEqual([s.typed(), existsSync(path), s.puts.length], [path, true, 0], what);
	}
	for (const start of ["\xff\xd8\xff\xe0", "GIF89a", "RIFF\n\x00\x00\x00WEBP"]) s.paste(Buffer.from(start, "latin1"));
});

test("other texts of pi at the cursor stay as they are", async (t) => {
	const s = await open(t);
	const name = `pi-clipboard-${randomUUID()}.png`;
	const files = [join(s.roam.dataDir, name), join(tmpdir(), `of-the-user-${name}`)];
	for (const path of files) writeFileSync(path, PNG);
	t.after(() => files.forEach((path) => rmSync(path, { force: true })));
	for (const text of ["words", "/etc/hosts", join(tmpdir(), name), ...files]) {
		s.type("");
		s.editor.insertTextAtCursor(text);
		assert.equal(s.typed(), text);
	}
	assert.deepEqual(files.map(existsSync), [true, true]);
});
