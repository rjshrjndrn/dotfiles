// The project notes without a server: pi's real library on a temporary git repo.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { notes } from "../src/acm-notes.ts";
import { EXT, textOf } from "./open.ts";

type Tool = { name: string; execute: (...args: object[]) => Promise<{ output: object[] }> };

/** `env`: the machine of the folder. `entries`: the text of each briefing entry that `freeze` writes. */
export function project(t: TestContext, { env = "node:local", git = true } = {}) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "acm-project-")));
	t.after(() => rmSync(root, { recursive: true }));
	if (git) execFileSync("git", ["init", "-q"], { cwd: root });
	const entries: string[] = [];
	const submit = async ({ entry }: { entry: { data: { text: string } } }) => void entries.push(entry.data.text);
	const harness = { location: async () => "here", env: async () => ({ id: env, cwd: root }), durable: { conversation: async () => ({ submit }) } };
	const { tools, all, freeze, folder } = notes({ registry: (key: unknown) => ({ value: key === SessionHarness ? harness : { session: "s" } }) } as never, ((path: string) => createRequire(EXT)(join(EXT, "../../pi/.pi/agent", path))) as never);
	const file = join(root, ".pi/memory.db");
	const sql = (text: string, ...values: (string | number)[]) => {
		const db = new DatabaseSync(file);
		try {
			return db.prepare(text).all(...values);
		} finally {
			db.close();
		}
	};
	const use = async (name: string, args: object) => textOf({ content: (await (tools as unknown as Tool[]).find((tool) => tool.name === name)!.execute(args, { conversationId: 1 }, {})).output });
	return {
		...{ root, file, sql, use, all, entries },
		folder: () => folder({ conversationId: 1 } as never, {} as never),
		freeze: () => freeze({ conversationId: 1 } as never, {} as never),
		/** Saves a note as the model does, and makes it `days` old. Gives its id. */
		add: async (note: string, { days = 0, ...more }: { days?: number; files?: string[]; ttlDays?: number } = {}) => {
			await use("acm_save_memory", { note, ...more });
			const [{ id }] = sql("SELECT id FROM nodes WHERE summary = ? ORDER BY ts DESC", note);
			sql("UPDATE nodes SET ts = ? WHERE id = ?", Date.now() - days * 86_400_000, String(id));
			return String(id);
		},
	};
}
