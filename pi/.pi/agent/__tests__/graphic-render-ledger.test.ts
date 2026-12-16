/**
 * ImageLedger: which kitty images one pi process keeps, and which it must
 * send or free again. Kitty deletes the oldest images when its store is full
 * (H1), and tmux drops passthrough while no client shows the session (F2).
 */
import { describe, expect, it } from "vitest";
import { ImageLedger } from "../omp-lib/graphic-render/image-ledger.ts";

/** Registers and sends each id, as the Image.render patch does. */
function sendAll(ledger: ImageLedger, ids: number[]): void {
	for (const id of ids) {
		ledger.register(id);
		ledger.markSent(id);
	}
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("ImageLedger budget", () => {
	it("keeps the 8 newest ids live", () => {
		const ledger = new ImageLedger(8);
		for (const id of range(1, 8)) expect(ledger.register(id)).toEqual({ live: true, frees: [] });
	});

	it("frees the oldest sent id one time when a 9th comes", () => {
		const ledger = new ImageLedger(8);
		sendAll(ledger, range(1, 8));
		expect(ledger.register(9)).toEqual({ live: true, frees: [1] });
		expect(ledger.register(1)).toEqual({ live: false, frees: [] });
	});

	it("does not free an id that kitty never got", () => {
		const ledger = new ImageLedger(8);
		for (const id of range(1, 8)) ledger.register(id);
		expect(ledger.register(9).frees).toEqual([]);
	});

	it("keeps the first-seen place of a known id", () => {
		const ledger = new ImageLedger(8);
		sendAll(ledger, range(1, 8));
		ledger.register(1);
		ledger.register(1);
		expect(ledger.register(9).frees).toEqual([1]);
	});

	it("needs a send only for a live id that kitty does not have", () => {
		const ledger = new ImageLedger(8);
		ledger.register(1);
		expect(ledger.needsSend(1)).toBe(true);
		ledger.markSent(1);
		expect(ledger.needsSend(1)).toBe(false);
		sendAll(ledger, range(2, 9));
		expect(ledger.needsSend(1)).toBe(false);
	});

	it("uses the budget it gets", () => {
		const ledger = new ImageLedger(2);
		sendAll(ledger, [1, 2]);
		expect(ledger.register(3).frees).toEqual([1]);
	});
});

describe("ImageLedger focus", () => {
	it("sends again on focus-in the ids sent while the focus was unknown", () => {
		const ledger = new ImageLedger(8);
		sendAll(ledger, [1, 2]);
		expect(ledger.setFocus(true)).toEqual({ resend: [1, 2], frees: [] });
		expect(ledger.setFocus(true)).toEqual({ resend: [], frees: [] });
	});

	it("sends again on focus-in the ids sent after a focus-out", () => {
		const ledger = new ImageLedger(8);
		ledger.setFocus(true);
		sendAll(ledger, [1]);
		expect(ledger.setFocus(false)).toEqual({ resend: [], frees: [] });
		sendAll(ledger, [2]);
		expect(ledger.setFocus(true)).toEqual({ resend: [2], frees: [] });
	});

	it("does not send again the ids sent with focus", () => {
		const ledger = new ImageLedger(8);
		ledger.setFocus(true);
		sendAll(ledger, [1]);
		ledger.setFocus(false);
		expect(ledger.setFocus(true).resend).toEqual([]);
	});

	it("frees again on focus-in the ids freed without focus", () => {
		const ledger = new ImageLedger(8);
		ledger.setFocus(false);
		sendAll(ledger, range(1, 8));
		expect(ledger.register(9).frees).toEqual([1]);
		expect(ledger.setFocus(true).frees).toEqual([1]);
		sendAll(ledger, [10]);
		ledger.setFocus(false);
		expect(ledger.setFocus(true).frees).toEqual([]);
	});

	it("does not send again an id that left the budget", () => {
		const ledger = new ImageLedger(8);
		sendAll(ledger, range(1, 8));
		ledger.register(9);
		expect(ledger.setFocus(true).resend).toEqual(range(2, 8));
	});
});

describe("ImageLedger reset", () => {
	it("returns the ids kitty holds and forgets all ids", () => {
		const ledger = new ImageLedger(8);
		ledger.setFocus(true);
		sendAll(ledger, [1, 2]);
		expect(ledger.reset()).toEqual([1, 2]);
		expect(ledger.register(1)).toEqual({ live: true, frees: [] });
		expect(ledger.needsSend(1)).toBe(true);
	});

	it("frees again on focus-in the ids it reset without focus", () => {
		const ledger = new ImageLedger(8);
		sendAll(ledger, [1]);
		ledger.setFocus(false);
		ledger.reset();
		expect(ledger.setFocus(true)).toEqual({ resend: [], frees: [1] });
	});
});
