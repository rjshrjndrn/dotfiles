// An MCP server that needs a header, on the pipes of this process: bridge.mjs <file: {"url", "headers"}, mode 0600>
import { readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { StreamableHttpTransport } from "@earendil-works/pi-mcp";

const stop = (why) => {
	console.error(why);
	process.exit(1);
};
// The message of an error can have the address or a header, so only its name goes out, here and below.
process.on("uncaughtException", ({ name }) => stop(name));

const file = process.argv[2];
if ((statSync(file).mode & 0o777) !== 0o600) stop("bridge: the file must have mode 0600");
// A redirect would take the header to another server.
const http = new StreamableHttpTransport({ ...JSON.parse(readFileSync(file, "utf8")), fetch: (to, init) => fetch(to, { ...init, redirect: "error" }) });
const answer = (message) => {
	if (message.result?.protocolVersion) http.setProtocolVersion(message.result.protocolVersion);
	// The only message that the transport makes by itself; its text has the body of an HTTP error.
	if (message.error?.message.startsWith("MCP response stream failed")) message.error.message = "bridge: the server's answer broke off";
	process.stdout.write(`${JSON.stringify(message)}\n`);
};
http.onMessage(answer);
http.onError(({ name }) => console.error(name));
await http.start();

const input = createInterface({ input: process.stdin }).on("close", () => http.close());
input.on("line", (line) => {
	const message = JSON.parse(line);
	http.send(message).catch(({ name }) => {
		if (name === "McpSessionExpiredError") stop(name); // Roam starts it again, with a new session
		console.error(name);
		if (message.method && message.id !== undefined) answer({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: name } });
	});
});
