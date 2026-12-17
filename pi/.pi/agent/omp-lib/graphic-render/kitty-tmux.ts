/**
 * Pure helpers for kitty graphics through tmux. No pi imports, so the unit
 * tests can load this file directly.
 *
 * tmux does not know the kitty graphics protocol. It reads a raw
 * `ESC _ G … ESC \` (APC) as a pane title, and it does not keep an image in
 * place when it redraws a pane. So the image goes in two parts:
 * 1. The image data and a virtual placement go to kitty in tmux DCS
 *    passthrough (`ESC P tmux; … ESC \`).
 * 2. The pane gets plain text: U+10EEEE placeholder cells. The foreground
 *    color holds the image id and combining diacritics hold the row and the
 *    column. tmux moves this text like other text, and kitty draws the image
 *    on it.
 * Spec: https://sw.kovidgoyal.net/kitty/graphics-protocol/#unicode-placeholders
 */

const PLACEHOLDER = "\u{10EEEE}";
const CHUNK_SIZE = 4096;

/** Row, column and id-byte diacritics, index = value (kitty gen/rowcolumn-diacritics.txt). */
const DIACRITICS = [
	0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d, 0x033e, 0x033f, 0x0346, 0x034a, 0x034b, 0x034c, 0x0350, 0x0351, 0x0352, 0x0357,
	0x035b, 0x0363, 0x0364, 0x0365, 0x0366, 0x0367, 0x0368, 0x0369, 0x036a, 0x036b, 0x036c, 0x036d, 0x036e, 0x036f, 0x0483, 0x0484,
	0x0485, 0x0486, 0x0487, 0x0592, 0x0593, 0x0594, 0x0595, 0x0597, 0x0598, 0x0599, 0x059c, 0x059d, 0x059e, 0x059f, 0x05a0, 0x05a1,
	0x05a8, 0x05a9, 0x05ab, 0x05ac, 0x05af, 0x05c4, 0x0610, 0x0611, 0x0612, 0x0613, 0x0614, 0x0615, 0x0616, 0x0617, 0x0657, 0x0658,
	0x0659, 0x065a, 0x065b, 0x065d, 0x065e, 0x06d6, 0x06d7, 0x06d8, 0x06d9, 0x06da, 0x06db, 0x06dc, 0x06df, 0x06e0, 0x06e1, 0x06e2,
	0x06e4, 0x06e7, 0x06e8, 0x06eb, 0x06ec, 0x0730, 0x0732, 0x0733, 0x0735, 0x0736, 0x073a, 0x073d, 0x073f, 0x0740, 0x0741, 0x0743,
	0x0745, 0x0747, 0x0749, 0x074a, 0x07eb, 0x07ec, 0x07ed, 0x07ee, 0x07ef, 0x07f0, 0x07f1, 0x07f3, 0x0816, 0x0817, 0x0818, 0x0819,
	0x081b, 0x081c, 0x081d, 0x081e, 0x081f, 0x0820, 0x0821, 0x0822, 0x0823, 0x0825, 0x0826, 0x0827, 0x0829, 0x082a, 0x082b, 0x082c,
	0x082d, 0x0951, 0x0953, 0x0954, 0x0f82, 0x0f83, 0x0f86, 0x0f87, 0x135d, 0x135e, 0x135f, 0x17dd, 0x193a, 0x1a17, 0x1a75, 0x1a76,
	0x1a77, 0x1a78, 0x1a79, 0x1a7a, 0x1a7b, 0x1a7c, 0x1b6b, 0x1b6d, 0x1b6e, 0x1b6f, 0x1b70, 0x1b71, 0x1b72, 0x1b73, 0x1cd0, 0x1cd1,
	0x1cd2, 0x1cda, 0x1cdb, 0x1ce0, 0x1dc0, 0x1dc1, 0x1dc3, 0x1dc4, 0x1dc5, 0x1dc6, 0x1dc7, 0x1dc8, 0x1dc9, 0x1dcb, 0x1dcc, 0x1dd1,
	0x1dd2, 0x1dd3, 0x1dd4, 0x1dd5, 0x1dd6, 0x1dd7, 0x1dd8, 0x1dd9, 0x1dda, 0x1ddb, 0x1ddc, 0x1ddd, 0x1dde, 0x1ddf, 0x1de0, 0x1de1,
	0x1de2, 0x1de3, 0x1de4, 0x1de5, 0x1de6, 0x1dfe, 0x20d0, 0x20d1, 0x20d4, 0x20d5, 0x20d6, 0x20d7, 0x20db, 0x20dc, 0x20e1, 0x20e7,
	0x20e9, 0x20f0, 0x2cef, 0x2cf0, 0x2cf1, 0x2de0, 0x2de1, 0x2de2, 0x2de3, 0x2de4, 0x2de5, 0x2de6, 0x2de7, 0x2de8, 0x2de9, 0x2dea,
	0x2deb, 0x2dec, 0x2ded, 0x2dee, 0x2def, 0x2df0, 0x2df1, 0x2df2, 0x2df3, 0x2df4, 0x2df5, 0x2df6, 0x2df7, 0x2df8, 0x2df9, 0x2dfa,
	0x2dfb, 0x2dfc, 0x2dfd, 0x2dfe, 0x2dff, 0xa66f, 0xa67c, 0xa67d, 0xa6f0, 0xa6f1, 0xa8e0, 0xa8e1, 0xa8e2, 0xa8e3, 0xa8e4, 0xa8e5,
	0xa8e6, 0xa8e7, 0xa8e8, 0xa8e9, 0xa8ea, 0xa8eb, 0xa8ec, 0xa8ed, 0xa8ee, 0xa8ef, 0xa8f0, 0xa8f1, 0xaab0, 0xaab2, 0xaab3, 0xaab7,
	0xaab8, 0xaabe, 0xaabf, 0xaac1, 0xfe20, 0xfe21, 0xfe22, 0xfe23, 0xfe24, 0xfe25, 0xfe26, 0x10a0f, 0x10a38, 0x1d185, 0x1d186, 0x1d187,
	0x1d188, 0x1d189, 0x1d1aa, 0x1d1ab, 0x1d1ac, 0x1d1ad, 0x1d242, 0x1d243, 0x1d244,
].map((codePoint) => String.fromCodePoint(codePoint));

/** Largest row or column count a placeholder can address. */
export const MAX_PLACEHOLDER_CELLS = DIACRITICS.length;

export interface KittyImage {
	imageId: number;
	columns: number;
	rows: number;
	/** Base64 PNG, all chunks joined. */
	data: string;
}

/** Wraps one escape sequence in tmux DCS passthrough; ESC bytes inside are doubled. */
export function wrapTmux(sequence: string): string {
	return `\x1bPtmux;${sequence.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`;
}

/**
 * Reads the kitty image that pi's `encodeKitty` wrote into the first line of an
 * `Image` component: `ESC_G a=T,f=100,q=2,C=1,c=…,r=…,i=…[,m=1];data ESC\`, then
 * `ESC_G m=1;data ESC\` chunks. Returns undefined for any other line.
 */
export function parseKittyImage(line: string | undefined): KittyImage | undefined {
	if (!line?.startsWith("\x1b_G")) return undefined;
	const commands = [...line.matchAll(/\x1b_G([^;\x1b]*);([^\x1b]*)\x1b\\/g)];
	if (commands.length === 0) return undefined;
	const controls = new Map(
		commands[0][1].split(",").map((pair) => pair.split("=", 2) as [string, string]),
	);
	const imageId = Number(controls.get("i"));
	const columns = Number(controls.get("c"));
	const rows = Number(controls.get("r"));
	if (!(imageId > 0 && columns > 0 && rows > 0)) return undefined;
	return { imageId, columns, rows, data: commands.map((command) => command[2]).join("") };
}

/** Transmits the PNG and creates a virtual placement of columns × rows, in passthrough chunks. */
export function transmitCommands(image: KittyImage): string {
	const { imageId, columns, rows, data } = image;
	let out = "";
	for (let offset = 0; offset < data.length || offset === 0; offset += CHUNK_SIZE) {
		const more = offset + CHUNK_SIZE < data.length ? 1 : 0;
		const controls =
			offset === 0 ? `a=T,U=1,f=100,q=2,i=${imageId},c=${columns},r=${rows},m=${more}` : `q=2,m=${more}`;
		out += wrapTmux(`\x1b_G${controls};${data.slice(offset, offset + CHUNK_SIZE)}\x1b\\`);
	}
	return out;
}

/** Replaces the virtual placement of an image already sent, for a new size. */
export function resizeCommands(image: KittyImage): string {
	const { imageId, columns, rows } = image;
	return (
		wrapTmux(`\x1b_Ga=d,d=i,i=${imageId},q=2\x1b\\`) +
		wrapTmux(`\x1b_Ga=p,U=1,i=${imageId},c=${columns},r=${rows},q=2\x1b\\`)
	);
}

/** Frees the image and its data in kitty (`d=I`), with no reply. */
export function deleteCommands(imageId: number): string {
	return wrapTmux(`\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`);
}

/** The last focus report in a chunk of input: true for focus-in, false for focus-out. */
export function focusChange(data: string): boolean | undefined {
	const reports = data.match(/\x1b\[[IO]/g);
	if (!reports) return undefined;
	return reports[reports.length - 1] === "\x1b[I";
}

/** The 1-row text that replaces an image outside the budget. */
export function oldImageLabel(fallback: string, budget: number): string {
	return `${fallback} not drawn: older than the ${budget} newest images`;
}

/**
 * One text line per image row. The 24 low bits of the id are the truecolor
 * foreground; the high byte, when set, is a third diacritic on each cell.
 * Every cell carries its own row and column, so a partial redraw stays correct.
 */
export function placeholderLines(imageId: number, columns: number, rows: number): string[] {
	const color = `\x1b[38;2;${(imageId >>> 16) & 0xff};${(imageId >>> 8) & 0xff};${imageId & 0xff}m`;
	const highByte = (imageId >>> 24) & 0xff;
	const idMark = highByte ? DIACRITICS[highByte] : "";
	const width = Math.min(columns, MAX_PLACEHOLDER_CELLS);
	const lines: string[] = [];
	for (let row = 0; row < Math.min(rows, MAX_PLACEHOLDER_CELLS); row++) {
		let line = color;
		for (let column = 0; column < width; column++) {
			line += PLACEHOLDER + DIACRITICS[row] + DIACRITICS[column] + idMark;
		}
		lines.push(`${line}\x1b[39m`);
	}
	return lines;
}

/**
 * Removes raw kitty APC commands (pi's image deletes). In tmux they reach no
 * terminal and set the pane title. Passthrough-wrapped commands (ESC ESC _G)
 * stay.
 */
export function stripKittyApc(text: string): string {
	return text.replace(/(?<!\x1b)\x1b_G[^\x1b]*\x1b\\/g, "");
}

/**
 * True where nothing draws kitty images: inside nvim :terminal (it drops kitty
 * APCs), or where KITTY_WINDOW_ID leaked through another program. pi-tui then
 * picks kitty and keeps empty rows. omp trusts KITTY_WINDOW_ID only with
 * TERM=xterm-kitty, no TERM_PROGRAM, or a multiplexer; this uses the same rule.
 */
export function noImageTerminal(env: Record<string, string | undefined>): boolean {
	if (env.NVIM) return true;
	if (!env.KITTY_WINDOW_ID || env.TMUX || env.TERM === "xterm-kitty") return false;
	const program = env.TERM_PROGRAM?.toLowerCase();
	return !!program && !["kitty", "ghostty", "wezterm"].includes(program);
}

/** True when the terminal outside tmux draws kitty Unicode placeholders. */
export function isPlaceholderTerminal(tmuxClient: string): boolean {
	return /kitty|ghostty/i.test(tmuxClient);
}
