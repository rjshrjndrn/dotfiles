// tla-gate config: <cwd>/<CONFIG_DIR_NAME>/tla-gate.json, read only in a trusted project.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../tla-gate-lib/config.ts";

function repo(config?: unknown): string {
	const cwd = mkdtempSync(join(tmpdir(), "tla-gate-config-"));
	if (config !== undefined) {
		mkdirSync(join(cwd, ".pi"));
		writeFileSync(join(cwd, ".pi/tla-gate.json"), typeof config === "string" ? config : JSON.stringify(config));
	}
	return cwd;
}

const valid = { guards: [{ spec: "specs/Foo.tla", config: "specs/Foo.cfg", code: ["src/foo/**"] }] };

describe("tla-gate config", () => {
	it("returns null when the project has no config file", () => {
		expect(loadConfig(repo(), { trusted: true, dirName: ".pi" })).toBeNull();
	});

	it("returns null in an untrusted project, even with a config file", () => {
		expect(loadConfig(repo(valid), { trusted: false, dirName: ".pi" })).toBeNull();
	});

	it("reads guards with absolute paths and a default name from the spec", () => {
		const cwd = repo(valid);
		expect(loadConfig(cwd, { trusted: true, dirName: ".pi" })).toEqual([
			{ name: "Foo", spec: join(cwd, "specs/Foo.tla"), config: join(cwd, "specs/Foo.cfg"), code: ["src/foo/**"] },
		]);
	});

	it("keeps a name that the config gives", () => {
		const cwd = repo({ guards: [{ ...valid.guards[0], name: "foo-gate" }] });
		expect(loadConfig(cwd, { trusted: true, dirName: ".pi" })?.[0].name).toBe("foo-gate");
	});

	it.each([
		["not JSON", "{oops", "JSON"],
		["no guards", {}, "guards"],
		["empty guards", { guards: [] }, "guards"],
		["spec is not .tla", { guards: [{ ...valid.guards[0], spec: "specs/Foo.txt" }] }, "spec"],
		["config is not .cfg", { guards: [{ ...valid.guards[0], config: "specs/Foo.txt" }] }, "config"],
		["code is empty", { guards: [{ ...valid.guards[0], code: [] }] }, "code"],
		["code is not strings", { guards: [{ ...valid.guards[0], code: [1] }] }, "code"],
		["duplicate names", { guards: [valid.guards[0], valid.guards[0]] }, "name"],
	])("throws with the file and the key when the config has %s", (_case, config, key) => {
		const cwd = repo(config);
		expect(() => loadConfig(cwd, { trusted: true, dirName: ".pi" })).toThrow(
			expect.objectContaining({ message: expect.stringMatching(new RegExp(`tla-gate\\.json.*${key}`, "s")) }),
		);
	});
});
