/**
 * /sec clipboard reader. Same command as pi's readClipboardText
 * (dist/utils/clipboard.js:65), which pi does not export.
 *
 * - On Wayland: wl-paste --no-newline --type text, output as text.
 * - Empty output gives null. No Wayland or a failed command gives an error.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readClipboardText } from "../sec-lib/clipboard.ts";

let bin: string;
const fake = (body: string) => {
	writeFileSync(join(bin, "wl-paste"), `#!/bin/sh\n${body}\n`);
	chmodSync(join(bin, "wl-paste"), 0o755);
};
const env = () => ({ PATH: `${bin}:/usr/bin:/bin`, WAYLAND_DISPLAY: "wayland-1" });

beforeAll(() => {
	bin = mkdtempSync(join(tmpdir(), "sec-clip-"));
});

describe("readClipboardText", () => {
	it("returns the text and passes pi's arguments", async () => {
		fake('[ "$*" = "--no-newline --type text" ] && printf %s "key:val ue" || exit 9');
		expect(await readClipboardText(env())).toBe("key:val ue");
	});

	it("returns null for an empty clipboard", async () => {
		fake("exit 0");
		expect(await readClipboardText(env())).toBeNull();
	});

	it("fails when wl-paste fails", async () => {
		fake("exit 1");
		await expect(readClipboardText(env())).rejects.toThrow();
	});

	it("fails without Wayland", async () => {
		await expect(readClipboardText({ PATH: env().PATH })).rejects.toThrow(/wayland/i);
	});
});
