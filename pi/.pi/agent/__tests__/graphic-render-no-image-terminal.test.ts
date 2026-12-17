/**
 * noImageTerminal: true where nothing draws kitty images, so pi must show the
 * text label and not keep empty rows. nvim :terminal drops kitty APCs (proven
 * on nvim 0.12, 0.13 and 0.14). KITTY_WINDOW_ID leaks into programs that run
 * inside kitty; omp trusts it only with TERM=xterm-kitty, no TERM_PROGRAM, or
 * a multiplexer.
 */
import { describe, expect, it } from "vitest";
import { noImageTerminal } from "../omp-lib/graphic-render/kitty-tmux.ts";

describe("noImageTerminal", () => {
	it("is true for pi.nvim inside tmux (TMUX cleared, KITTY_WINDOW_ID leaked)", () => {
		expect(
			noImageTerminal({ NVIM: "/run/user/1000/nvim.1.0", TMUX: "", TERM: "xterm-256color", TERM_PROGRAM: "tmux", KITTY_WINDOW_ID: "1" }),
		).toBe(true);
	});

	it("is true inside nvim :terminal even when TMUX is still set", () => {
		expect(noImageTerminal({ NVIM: "/tmp/nvim.sock", TMUX: "/tmp/tmux-1000/default,1,0", TERM: "xterm-256color" })).toBe(true);
	});

	it("is true inside nvim run straight in kitty", () => {
		expect(noImageTerminal({ NVIM: "/tmp/nvim.sock", TERM: "xterm-256color", KITTY_WINDOW_ID: "1" })).toBe(true);
	});

	it("is true when KITTY_WINDOW_ID leaked behind another TERM_PROGRAM", () => {
		expect(noImageTerminal({ KITTY_WINDOW_ID: "1", TERM: "xterm-256color", TERM_PROGRAM: "tmux" })).toBe(true);
		expect(noImageTerminal({ KITTY_WINDOW_ID: "1", TERM: "xterm-256color", TERM_PROGRAM: "vscode" })).toBe(true);
	});

	it("is false in kitty itself", () => {
		expect(noImageTerminal({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" })).toBe(false);
		expect(noImageTerminal({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty", TERM_PROGRAM: "tmux" })).toBe(false);
		expect(noImageTerminal({ KITTY_WINDOW_ID: "1", TERM: "xterm-256color" })).toBe(false);
		expect(noImageTerminal({ KITTY_WINDOW_ID: "1", TERM: "xterm-256color", TERM_PROGRAM: "kitty" })).toBe(false);
	});

	it("is false for terminals that draw kitty images with a leaked KITTY_WINDOW_ID", () => {
		expect(noImageTerminal({ KITTY_WINDOW_ID: "1", TERM: "xterm-ghostty", TERM_PROGRAM: "ghostty" })).toBe(false);
		expect(noImageTerminal({ KITTY_WINDOW_ID: "1", TERM: "wezterm", TERM_PROGRAM: "WezTerm" })).toBe(false);
	});

	it("is false in a plain tmux pane, which the tmux path handles", () => {
		expect(
			noImageTerminal({ TMUX: "/tmp/tmux-1000/default,1,0", TERM: "tmux-256color", TERM_PROGRAM: "tmux", KITTY_WINDOW_ID: "1" }),
		).toBe(false);
	});

	it("is false when nothing leaked", () => {
		expect(noImageTerminal({ TERM: "xterm-256color", TERM_PROGRAM: "vscode" })).toBe(false);
		expect(noImageTerminal({})).toBe(false);
	});
});
