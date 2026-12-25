// After a lost connection, the program attaches again, from zero and without end. Only a refusal ends that.
import { setTimeout as sleep } from "node:timers/promises";

export async function stayConnected({ link, connect, terminal, pause = sleep }) {
	for (;;) {
		await link.closed;
		terminal.lose();
		let screen;
		for (let ms = 250; screen === undefined; ms = Math.min(2 * ms, 5000)) {
			await pause(ms);
			try {
				link = await connect();
				screen = await terminal.read(link);
			} catch (error) {
				if (error.refused) throw error;
				link.close();
			}
		}
		await terminal.show(screen);
	}
}
