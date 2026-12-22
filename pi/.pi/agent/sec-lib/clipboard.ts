// /sec clipboard reader: the command pi's readClipboardText runs on
// Wayland (dist/utils/clipboard.js:65). pi does not export that function.

import { execFile } from "node:child_process";

export function readClipboardText(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
	if (!env.WAYLAND_DISPLAY) return Promise.reject(new Error("No Wayland session: use the terminal paste."));
	return new Promise((resolve, reject) => {
		execFile("wl-paste", ["--no-newline", "--type", "text"], { env, timeout: 5000, encoding: "utf8" }, (err, out) =>
			err ? reject(err) : resolve(out || null),
		);
	});
}
