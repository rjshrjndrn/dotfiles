/**
 * /sec spawn context. Spec: sec-lib/model/Sec.tla (Spawn: env holds only
 * the named secrets that the store has). Runs the real /bin/bash, as pi
 * does on Linux (dist/utils/shell.js:166).
 *
 * - SEC_<NAME> goes into the env only for names the command uses.
 * - "export -n" keeps it a shell variable: children do not get it.
 * - A command that uses no secret runs unchanged.
 */
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { secSpawn } from "../sec-lib/spawn.ts";

const X = { name: "X", value: "token: s3cr3t-Value_42" };
const Y = { name: "Y", value: "other-secret-77" };
const base = (command: string) => ({ command, cwd: "/tmp", env: { PATH: process.env.PATH, HOME: "/tmp" } });

function bash(command: string, entries = [X, Y]) {
	const c = secSpawn(base(command), entries);
	const r = spawnSync("/bin/bash", ["-c", c.command], { cwd: c.cwd, env: c.env, encoding: "utf8" });
	return { out: r.stdout, code: r.status, ctx: c };
}

describe("secSpawn", () => {
	it("gives the value to the shell", () => {
		expect(bash('printf %s "$SEC_X"').out).toBe(X.value);
	});

	it("works as a file with process substitution (yq, grep)", () => {
		expect(bash("yq '.token' <(printf %s \"$SEC_X\")").out.trim()).toBe("s3cr3t-Value_42");
		expect(bash('grep -c s3cr3t <(printf %s "$SEC_X")').out.trim()).toBe("1");
	});

	it("keeps the value from children (printenv, env, bash -c)", () => {
		const r = bash(': "$SEC_X"; printenv SEC_X; env | grep -c ^SEC_; bash -c \'echo "[${SEC_X:-}]"\'');
		expect(r.out).not.toContain("s3cr3t");
		expect(r.out).toBe("0\n[]\n");
	});

	it("gives only the secrets the command names", () => {
		const r = bash('printf %s "$SEC_X"');
		expect(r.ctx.env.SEC_X).toBe(X.value);
		expect(r.ctx.env).not.toHaveProperty("SEC_Y");
	});

	it("removes a store name from an env that has it from outside", () => {
		const c = secSpawn({ ...base("ls"), env: { SEC_Y: "stale" } }, [X, Y]);
		expect(c.env).not.toHaveProperty("SEC_Y");
	});

	it("keeps the context when the command names no secret", () => {
		const b = base("echo hi");
		expect(secSpawn(b, [X, Y])).toEqual(b);
	});

	it("keeps the exit code of the command", () => {
		expect(bash(': "$SEC_X"; exit 3').code).toBe(3);
	});
});
