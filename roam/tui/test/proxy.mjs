// A TCP proxy before the test server, to lose the connection in each way.
import net from "node:net";

export async function startProxy(url) {
	const { port, hostname } = new URL(url);
	const pairs = new Set();
	const proxy = {
		/** Bytes to the server and from it pass. If not, they are lost, and so is a close: a frozen network. */
		...{ up: true, down: true },
		/** A new connection ends at once, as with a server that is down. */
		refuse: false,
		/** The token of a new connection is wrong. */
		expired: false,
		/** The number of connections that got through to the server. */
		opened: 0,
		cut() {
			for (const end of pairs) end.destroy();
			pairs.clear();
			proxy.up = proxy.down = true;
		},
		close() {
			proxy.cut();
			server.close();
		},
	};
	const server = net.createServer((client) => {
		if (proxy.refuse) return client.destroy();
		proxy.opened++;
		const roam = net.connect(port, hostname);
		for (const end of [client, roam]) pairs.add(end.on("error", () => {}));
		client.once("data", (first) => {
			// Roam accepts only its own address as the host.
			let head = first.toString("latin1").replace(/^Host: .*$/im, `Host: ${hostname}:${port}`);
			if (proxy.expired) head = head.replace(/Bearer \S+/, "Bearer expired");
			roam.write(Buffer.from(head, "latin1"));
			client.on("data", (bytes) => proxy.up && roam.write(bytes));
		});
		roam.on("data", (bytes) => proxy.down && client.write(bytes));
		client.on("close", () => proxy.up && roam.destroy());
		roam.on("close", () => proxy.down && client.destroy());
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	proxy.url = `ws://127.0.0.1:${server.address().port}/chord`;
	return proxy;
}
