// A TCP proxy before the test server, to lose the connection in each way.
import net from "node:net";

export async function startProxy(url) {
	let { port, hostname } = new URL(url);
	let token;
	const pairs = new Set();
	const proxy = {
		/** Bytes to the server and from it pass. If not, they are lost, and so is a close: a frozen network. */
		...{ up: true, down: true },
		/** A new connection ends at once, as with a server that is down. */
		refuse: false,
		/** The token of a new connection is wrong. */
		expired: false,
		/** A login page before Roam answers each PUT and GET. */
		login: false,
		/** The number of connections that got through to the server. */
		opened: 0,
		/** The server is there now, with another token. */
		moved(to) {
			({ port, hostname } = new URL(to.url));
			token = to.token;
		},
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
		client.on("data", (bytes) => {
			if (!proxy.up) return;
			// Each request of a connection: Roam accepts only its own address as the host.
			let head = bytes.toString("latin1");
			if (!/^(GET|PUT) \S+ HTTP/.test(head)) return proxy.login || roam.write(bytes);
			if (proxy.login) {
				const answer = head.startsWith("PUT") ? "303 See Other\r\nLocation: /login" : "200 OK";
				return client.end(`HTTP/1.1 ${answer}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
			}
			head = head.replace(/^Host: .*$/im, `Host: ${hostname}:${port}`);
			if (token) head = head.replace(/Bearer \S+/, `Bearer ${token}`);
			if (proxy.expired) head = head.replace(/Bearer \S+/, "Bearer expired");
			roam.write(Buffer.from(head, "latin1"));
		});
		roam.on("data", (bytes) => proxy.down && client.write(bytes));
		client.on("close", () => proxy.up && roam.destroy());
		roam.on("close", () => proxy.down && client.destroy());
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	proxy.url = `ws://127.0.0.1:${server.address().port}/chord`;
	return proxy;
}
