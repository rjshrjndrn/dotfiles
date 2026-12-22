/**
 * /sec names. Spec: sec-lib/model/Sec.tla (Spawn: env holds only the named
 * secrets that the store has).
 *
 * - A name is an upper-case shell word. The env variable is SEC_<NAME>.
 * - A command uses a secret when SEC_<NAME> shows as a whole word.
 */
import { describe, it, expect } from "vitest";
import { isValidName, envName, referencedNames } from "../sec-lib/names.ts";

describe("isValidName", () => {
	it.each(["A", "GH_TOKEN", "K8S_2", "X".repeat(64)])("accepts %s", (n) => {
		expect(isValidName(n)).toBe(true);
	});

	it.each(["", "gh", "1A", "_A", "A-B", "A B", "A$", "X".repeat(65)])("refuses %j", (n) => {
		expect(isValidName(n)).toBe(false);
	});
});

describe("envName", () => {
	it("adds the SEC_ prefix", () => {
		expect(envName("GH_TOKEN")).toBe("SEC_GH_TOKEN");
	});
});

describe("referencedNames", () => {
	const names = ["X", "GH_TOKEN"];

	it.each([
		['yq .a <(printf %s "$SEC_X")', ["X"]],
		["echo ${SEC_X}", ["X"]],
		["echo ${#SEC_X}", ["X"]],
		["echo ${SEC_X:-none}", ["X"]],
		['curl -H "Authorization: Bearer $SEC_GH_TOKEN" -u u:$SEC_X', ["X", "GH_TOKEN"]],
	])("finds the names in %s", (cmd, want) => {
		expect(referencedNames(cmd, names).sort()).toEqual([...want].sort());
	});

	it.each(["echo $SEC_XY", "echo $MYSEC_X", "echo SEC_GH_TOKENS", "ls", "echo $X"])(
		"finds nothing in %s",
		(cmd) => {
			expect(referencedNames(cmd, names)).toEqual([]);
		},
	);

	it("returns each name one time", () => {
		expect(referencedNames("echo $SEC_X $SEC_X", names)).toEqual(["X"]);
	});
});
