import { describe, it, expect } from "vitest";
import { callLabel, errorSummary, formatDuration, formatLine } from "../omp-lib/line.ts";

/** One activity line, shared by compact tool rows and the subagent tree. */

describe("callLabel", () => {
	it("uses the intent when allowed", () => {
		expect(callLabel({ i: "Reading preset.", path: "/a" }, true)).toBe("Reading preset");
	});
	it("else uses the first string arg's first line, cleaned", () => {
		expect(callLabel({ i: "x", timeout: 5, command: "  echo a\necho b" }, false)).toBe("echo a");
		expect(callLabel({ path: "a\tb\u001b[31m" }, true)).toBe("a b");
		expect(callLabel({ n: 1 }, true)).toBe("");
	});
});

describe("errorSummary", () => {
	it("bash exit code from the last line", () => {
		expect(errorSummary("bash: cfg: command not found\n\nCommand exited with code 127")).toBe("[exit code 127]");
	});
	it("else the first non-empty line", () => {
		expect(errorSummary("\n  ENOENT: no\tsuch \u001b[31mfile\nstack")).toBe("ENOENT: no such file");
		expect(errorSummary("")).toBeUndefined();
	});
});

describe("formatDuration", () => {
	it("ms, seconds, minutes", () => {
		expect(formatDuration(5)).toBe("5ms");
		expect(formatDuration(6500)).toBe("6.5s");
		expect(formatDuration(125000)).toBe("2m5s");
		expect(formatDuration(59999)).toBe("1m0s");
		expect(formatDuration(119999)).toBe("2m0s");
		expect(formatDuration(undefined)).toBe("");
	});
});

describe("formatLine", () => {
	const theme = { fg: (_c: string, s: string) => s } as any;
	const ui = { truncateToWidth: (s: string, w: number) => s.slice(0, w), visibleWidth: (s: string) => s.length };
	const t = new Date(2026, 0, 1, 19, 45, 55).getTime();

	it("prefix, time, glyph, tool, label, error, duration", () => {
		const line = { tool: "bash", label: "Run it", time: t, status: "error" as const, durationMs: 133, error: "[exit code 1]" };
		expect(formatLine(line, theme, "├─ ", 200, ui)).toBe("├─ 19:45:55 ✗ bash Run it — [exit code 1] 133ms");
	});

	it("cuts only the label; no time when unknown", () => {
		const line = { tool: "read", label: "a long label here", status: "pending" as const };
		expect(formatLine(line, theme, "", 15, ui)).toBe("… read a long ");
		expect(formatLine({ ...line, durationMs: 5 }, theme, "", 15, ui)).toBe("… read a lo 5ms");
	});
});
