// An MCP server that needs a header, on the pipes of this process: bridge.mjs <file: {"url", "headers"}, mode 0600>
import { readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { StreamableHttpTransport } from "@earendil-works/pi-mcp";

const stop = (why) => {
	console.error(why);
	process.exit(1);
};
// The message of an error can have the address or a header, so only its name and code go out, here and below.
const label = ({ name, code, cause }) => [name, cause?.code ?? code].filter(Boolean).join(" ");
process.on("uncaughtException", (error) => stop(label(error)));

if ((statSync(process.argv[2]).mode & 0o777) !== 0o600) stop("bridge: the file must have mode 0600");
const config = readFileSync(process.argv[2], "utf8");
if (config.includes("${")) stop("bridge: the file has a ${NAME}, write the real value");
// A redirect would take the header to another server.
const straight = async (to, init) => {
	const answer = await fetch(to, { ...init, redirect: "manual" });
	if (answer.status < 300 || answer.status > 399) return answer;
	await answer.body?.cancel();
	throw Object.assign(new Error(), { name: "bridge: the server redirects, write its final address in the file" });
};
const http = new StreamableHttpTransport({ ...JSON.parse(config), fetch: straight });
const answer = (message) => {
	if (message.result?.protocolVersion) http.setProtocolVersion(message.result.protocolVersion);
	// The only message that the transport makes by itself; its text has the body of an HTTP error.
	if (message.error?.message.startsWith("MCP response stream failed")) message.error.message = "bridge: the server's answer broke off";
	process.stdout.write(`${JSON.stringify(message)}\n`);
};
http.onMessage(answer);
http.onError((error) => console.error(label(error)));
await http.start();

const input = createInterface({ input: process.stdin }).on("close", () => http.close());
input.on("line", (line) => {
	const message = JSON.parse(line);
	http.send(message).catch((error) => {
		if (error.name === "McpSessionExpiredError") stop(error.name); // Roam starts it again, with a new session
		console.error(label(error));
		if (message.method && message.id !== undefined) answer({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: label(error) } });
	});
});
