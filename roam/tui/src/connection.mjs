// The 1 owner of the link. After a loss, the program attaches again, from zero and without end; only a refusal ends that.
// A change of the session is here too, so a loss and a change never run at one time.
import { setTimeout as sleep } from "node:timers/promises";

export async function stayConnected({ link, connect, terminal, pause = sleep }) {
	for (;;) {
		const wanted = await Promise.race([link.closed, terminal.wanted()]);
		let screen;
		if (wanted) {
			let next;
			try {
				next = await connect(wanted.session);
				screen = await terminal.read(next);
				terminal.settled(); // the user can send a text in the meantime
			} catch (error) {
				next?.close();
				wanted.failed(error);
				continue; // on the old link; if it closed in the meantime, the next step sees that
			}
			await terminal.change(screen);
			link.close();
			link = next;
			wanted.done();
			continue;
		}
		terminal.lose();
		const { session } = link;
		for (let ms = 250; screen === undefined; ms = Math.min(2 * ms, 5000)) {
			await pause(ms);
			try {
				link = await connect(session);
				screen = await terminal.read(link);
			} catch (error) {
				if (error.refused) throw error;
				link.close();
			}
		}
		await terminal.show(screen);
	}
}
