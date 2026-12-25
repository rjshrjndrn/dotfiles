// A session made from a private one has no more readers than it (../../model/Fork.tla: Readers). A second person looks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { attach } from "../src/link.mjs";
import { messagesOf } from "../src/mirror.mjs";
import { setPrivate } from "./chat.mjs";
import { TREE } from "./fixture.ts";
import { open as openLive } from "./live.mjs";
import { fork, said, until } from "./terminal.mjs";

/** A terminal, and `seen`: the names and the prompts of the sessions that another editor of the place can see. */
async function open(t) {
	const s = await openLive(t, ["ONE", "TWO", "THREE"], { plugins: [TREE] });
	const own = await s.roam.make("of the editor");
	const token = await s.roam.tokenOf("editor", s.roam.pi);
	const asOther = (session) => attach({ url: s.roam.url, token, session });
	const other = await asOther(own);
	t.after(() => other.close());
	const seen = async () => {
		const found = {};
		for (const { name, workspace } of await other.sessions()) {
			if (workspace === own) continue;
			const link = await asOther(workspace);
			found[name] = said((await link.history()).flatMap(messagesOf));
			link.close();
		}
		return found;
	};
	await until("the plugin", () => s.live.link.hasFork());
	return Object.assign(s, { seen, asOther });
}
const first = (s) => s.session.getUserMessagesForForking()[0].entryId;
const MAKE = {
	"/new": (s) => s.enter("/new"),
	"/fork at the first prompt": (s) => fork(s, first(s)),
	"/fork": (s) => fork(s, s.session.getUserMessagesForForking()[1].entryId),
	"/clone": (s) => fork(s),
};
for (const [what, make] of Object.entries(MAKE))
	test(`${what} in a private session: another editor of the place sees no name and no text`, async (t) => {
		const s = await open(t);
		await setPrivate(s.roam, true);
		for (const text of ["a secret", "more"]) await s.session.prompt(text);
		await make(s);
		assert.notEqual(s.at(), s.roam.session);
		s.type("");
		await s.session.prompt("a secret again");
		await until("the name", () => s.sessionManager.getSessionName() !== "New session");
		assert.deepEqual(await s.seen(), {});
		await assert.rejects(s.asOther(s.at()));
	});
test("/new in a session that is not private: the other editor sees it", async (t) => {
	const s = await open(t);
	await s.enter("/new");
	await s.session.prompt("for all");
	await until("the name", async () => (await s.seen())["for all"]);
	assert.deepEqual(await s.seen(), { Demo: [], "for all": ["for all"] });
});
test("a session made private just before: the terminal does not use an old value", async (t) => {
	const s = await open(t);
	const { link } = s.live;
	for (let n = 0; n < 5; n++) {
		await setPrivate(s.roam, true);
		await link.makeSession({ ...s.roam.model }, null);
		assert.deepEqual(await s.seen(), {});
		await setPrivate(s.roam, false);
		assert.deepEqual(await s.seen(), { Demo: [] });
	}
});
