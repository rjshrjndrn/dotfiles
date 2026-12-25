// The tree plugin on Roam's real server (test build) with a faux model. The client is a client of Roam, not the terminal.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	idOf,
	ThingsList,
	webSocketLink,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";
import { WebSocket } from "ws";
import { requestsOf, startRoam, TREE } from "../../tui/test/fixture.ts";
import { Tree } from "../contract.ts";

type Roam = Awaited<ReturnType<typeof startRoam>>;
type Client = Awaited<ReturnType<typeof connect>>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, check: () => T | Promise<T>, ms = 10_000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
		const found = await check();
		if (found) return found;
	}
	throw new Error(`timeout: ${what}`);
}

// biome-ignore-start lint/suspicious/noExplicitAny: a test client that reads Roam's values as plain data
async function connect(roam: Roam, token = roam.token) {
	const host = createHost({ onError: () => {} });
	await host.load([], context);
	const socket = new WebSocket(roam.url, { headers: { authorization: `Bearer ${token}` } });
	host.connect(webSocketLink(socket as any), { principal: { kind: "server" } } as any, context);
	const { session } = roam;
	const views = new Map<string, any>();
	const follow = async (member: any, on: (value: any) => void) => {
		const read = () => member.value !== undefined && on(member.value);
		(await member.watch(context)).start(async () => void read());
		read();
	};
	const conversation = async (key: string) => {
		const ref: any = host.hold(AgentConversation, { session, conversation: key } as any, context);
		if (!views.has(key)) {
			await follow(ref.view, (view) => views.set(key, view));
			await until(`view of ${key}`, () => views.has(key));
		}
		return ref;
	};
	const things = host.hold(ThingsList, { workspace: session, kind: AgentKind.name, from: "" } as any, context);
	const now = { main: "", branches: [] as any[], rows: [] as any[] };
	await follow(things.list, (list) => Object.assign(now, { rows: list?.rows ?? [] }));
	await until("the agent", () => now.rows.length > 0);
	const agent: any = host.hold(
		AgentKind.contract,
		{ workspace: session, thing: idOf(AgentKind, now.rows[0]) } as any,
		context,
	);
	await follow(agent.main, (main) => Object.assign(now, { main }));
	const tree: any = host.hold(Tree, { session } as any, context);
	await follow(tree.branches, (branches) => Object.assign(now, { branches }));
	await until("main and branches", () => now.main && now.branches.length > 0);
	const busy = (key: string) => {
		const { docs } = views.get(key);
		return Boolean(docs["pi.live"]?.run || docs["pi.inbox"]?.items?.length);
	};
	const texts = (key: string): string[] =>
		views
			.get(key)
			.entries.flatMap((entry: any) =>
				(entry.model ?? []).map((message: any) =>
					(typeof message.content === "string"
						? message.content
						: message.content.map((part: any) => part.text ?? "").join("")
					)
						.replace(/<sender[^>]*\/>\s*/g, "")
						.trim(),
				),
			);
	return {
		now,
		tree,
		busy,
		texts,
		move: (from: string, at?: number): Promise<string> =>
			tree.move(at === undefined ? { from } : { from, at }, context),
		see: conversation,
		/** The newest entry with this text. */
		entry: (key: string, text: string): number =>
			views
				.get(key)
				.entries.filter((entry: any) => JSON.stringify(entry.model ?? []).includes(text))
				.at(-1).id,
		send: async (key: string, text: string) =>
			void (await (
				await conversation(key)
			).submit({ parts: [text], whenBusy: "followUp", requestId: randomUUID() }, context)),
		idle: async (key: string, answer: string) => {
			await conversation(key);
			await until(`${answer} in ${key}`, () => texts(key).some((text) => text.includes(answer)) && !busy(key));
		},
		stop: async (key: string) => (await conversation(key)).abort(context),
		close: () => socket.close(),
	};
}
// biome-ignore-end lint/suspicious/noExplicitAny: see above

let roam: Roam;
let client: Client;
const start = async (script: string[]) => {
	roam = await startRoam(script, { plugins: [TREE] });
	client = await connect(roam);
};
const stop = async () => {
	client.close();
	await roam.close();
};
const ask = async (key: string, text: string, answer: string) => {
	await client.send(key, text);
	await client.idle(key, answer);
};

test("branches of one session", async (t) => {
	await start(["ONE", "TWO", "THREE", "FOUR"]);
	try {
		let fork = "";
		await t.test("a new session has one branch without a parent", () => {
			assert.deepEqual(client.now.branches, [{ conversation: "1" }]);
		});
		await ask("1", "first question", "ONE");
		await ask("1", "second question", "TWO");
		const one = client.entry("1", "ONE");
		const two = client.entry("1", "TWO");

		await t.test("a move to the newest entry of main makes no branch", async () => {
			assert.equal(await client.move("1", two), "1");
			assert.equal(client.now.branches.length, 1);
		});
		await t.test("a move to an old answer makes a branch, and main is that branch", async () => {
			fork = await client.move("1", one);
			assert.notEqual(fork, "1");
			await until("main", () => client.now.main === fork);
			await until("the branch", () => client.now.branches.length === 2);
			assert.deepEqual(client.now.branches[1], { conversation: fork, parent: { conversation: "1", at: one } });
		});
		await t.test("the same move 2 times makes 1 branch", async () => {
			assert.equal(await client.move("1", one), fork);
			assert.equal(await client.move("1", two), "1");
			await until("main", () => client.now.main === "1");
			assert.equal(await client.move("1", one), fork);
			await until("main", () => client.now.main === fork);
			assert.equal(client.now.branches.length, 2);
		});
		await t.test("the next model request has no text of the branch left, and that branch is whole", async () => {
			await ask(fork, "new question", "TWO");
			const request = requestsOf(roam).at(-1) ?? "";
			assert.match(request, /first question/);
			assert.match(request, /ONE/);
			assert.match(request, /new question/);
			assert.doesNotMatch(request, /second question|TWO/);
			await client.see("1");
			assert.deepEqual(client.texts("1").filter(Boolean), ["first question", "ONE", "second question", "TWO"]);
		});
		await t.test("a branch with its own entries is not used again for the entry where it starts", async () => {
			const other = await client.move("1", one);
			assert.ok(![fork, "1"].includes(other));
			await until("3 branches", () => client.now.branches.length === 3);
		});
		await t.test("a false key is refused, and main stays", async () => {
			const { main } = client.now;
			const own = client.entry(fork, "new question");
			await assert.rejects(client.move("999", one), /no conversation 999/);
			await assert.rejects(client.move("1", own), /no entry/, "an entry of another branch");
			await assert.rejects(client.move("1", 99_999), /no entry/);
			assert.equal(client.now.main, main);
			assert.equal(client.now.branches.length, 3);
		});
		await t.test("without an entry, the branch is empty, and the same move 2 times makes 1", async () => {
			const empty = await client.move("1");
			assert.equal(await client.move(fork), empty);
			await until("4 branches", () => client.now.branches.length === 4);
			assert.deepEqual(client.now.branches[3], { conversation: empty });
			await ask(empty, "question on the empty branch", "ONE");
			assert.doesNotMatch(requestsOf(roam).at(-1) ?? "", /first question/);
		});
		await t.test("a person who can write but not configure cannot move, and main stays", async () => {
			const { main } = client.now;
			for (const role of ["viewer", "participant"] as const) {
				const other = await connect(roam, await roam.tokenOf(role));
				assert.equal(withTicks(other.tree, "configure" as never), undefined, role);
				assert.equal(other.now.branches.length, 4, "each person who can read sees the branches");
				await assert.rejects(async () => other.move("1", one), role);
				other.close();
			}
			const editor = await connect(roam, await roam.tokenOf("editor"));
			assert.equal(await editor.move(main, client.entry(main, "ONE")), main);
			editor.close();
			assert.equal(client.now.main, main);
		});
		await t.test("a new branch of one person comes to the open client of another", async () => {
			const editor = await connect(roam, await roam.tokenOf("editor"));
			const made = await editor.move("1", client.entry("1", "first question"));
			await until("the list of the owner", () => client.now.branches.length === 5);
			assert.equal(client.now.branches[4].conversation, made);
			await client.move("1");
			for (const one of [client, editor]) await until("the 6th branch", () => one.now.branches.length === 6);
			assert.deepEqual(editor.now.branches, client.now.branches);
			editor.close();
		});
	} finally {
		await stop();
	}
});

test("move refuses a busy session", async (t) => {
	const spawn = callAnswer("codemode", {
		code: 'return await tools.pi__subagents__tools__spawn({ name: "kid", task: "work" })',
	});
	// The answers go by the number of answers of a conversation: the subagent runs the first two.
	await start([callAnswer("spike_slow", { ms: 1500 }), "FIRST", spawn, "SPAWNED", "REPORT-SEEN", "LAST"]);
	try {
		await t.test("a run and a queued input", async () => {
			await client.send("1", "slow question");
			await until("the run", () => client.busy("1"));
			await client.send("1", "queued question");
			await until("the entry", () => client.texts("1").includes("slow question"));
			await assert.rejects(client.move("1", client.entry("1", "slow question")), /busy/);
			assert.equal(client.now.main, "1");
			assert.equal(client.now.branches.length, 1);
		});
		await t.test("a subagent that works when main is idle", async () => {
			// The queued question got the answer with the spawn.
			await client.idle("1", "SPAWNED");
			const first = client.entry("1", "FIRST");
			await assert.rejects(client.move("1", first), /subagent/);
			assert.equal(client.now.main, "1");
			assert.equal(client.now.branches.length, 1);
			await client.idle("1", "REPORT-SEEN");
			await until("the move", () => client.move("1", first).catch(() => ""));
			assert.equal(
				client.now.branches.some(({ conversation }) => conversation === "1"),
				true,
			);
		});
	} finally {
		await stop();
	}
});

test("a run on a branch that is not main does not refuse a move", async () => {
	await start(["ONE", callAnswer("spike_slow", { ms: 60_000 })]);
	try {
		await ask("1", "first question", "ONE");
		const empty = await client.move("1");
		await client.send("1", "stray question");
		await until("the stray run", () => client.busy("1"));
		const fork = await client.move("1", client.entry("1", "ONE"));
		assert.ok(!["1", empty].includes(fork));
		await until("main", () => client.now.main === fork);
		assert.equal(client.busy("1"), true, "the stray run goes on");
		await client.stop("1");
	} finally {
		await stop();
	}
});
