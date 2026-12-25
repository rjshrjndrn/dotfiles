// The 1 owner of the link. After a loss, the program attaches again, from zero and without end; only a refusal ends that.
// A change of the session is here too, so a loss and a change never run at one time.
import { setTimeout as sleep } from "node:timers/promises";

/**
 * How long a call of a change can wait. The longest good answer is that of a fork: 30 s for the limit of the server
 * (../../tree/server.ts), and 8 s for 2 round trips of the slowest link that can attach (3.7 s) and for a copy of 8 MB
 * (0.5 s). The rest is for a slow server.
 */
export const ANSWER_MS = 45_000;
/** The result of a call to Roam, or an error after `ms`: a call can stay without an answer on a good link. */
export function inTime(work, ms = ANSWER_MS) {
	const { promise, reject } = Promise.withResolvers();
	const timer = setTimeout(() => reject(Object.assign(new Error(`it gave no answer in ${ms / 1000} s`), { late: true })), ms);
	return Promise.race([work, promise]).finally(() => clearTimeout(timer));
}

export async function stayConnected({ link, connect, terminal, pause = sleep }) {
	for (;;) {
		const wanted = await Promise.race([link.closed, terminal.wanted()]);
		let screen;
		if (wanted) {
			let next;
			try {
				next = await connect(wanted.session);
				screen = await terminal.read(next);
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
