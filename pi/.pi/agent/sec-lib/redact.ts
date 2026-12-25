// /sec redaction: exact match of a value and of its JSON, URL, hex and base64
// form in one piece. These get through: a changed value (cut, rev, a hash), an
// encoding that a program breaks into lines (base64, xxd -p), and a value with
// a quote, a space, a newline or a non-ASCII character in another form (set -x,
// printf %q, HTML, echo $SEC_X without quotes). For the last one, see pieces().

export type Entry = { name: string; value: string };

export const MIN_FORM = 6; // shorter forms match unrelated text

/** Sec.tla RS(c): the store at call start + the store now, each entry one time. */
export function redactionSet(snapshot: Entry[], live: Entry[]): Entry[] {
	const seen = new Set<string>();
	return [...snapshot, ...live].filter((e) => {
		const k = `${e.name}\0${e.value}`;
		return seen.has(k) ? false : (seen.add(k), true);
	});
}

/** base64 characters that depend only on the value, when the value starts at byte offset k of a group. */
function base64Core(value: Buffer, k: number, enc: "base64" | "base64url"): string {
	const s = Buffer.concat([Buffer.alloc(k), value]).toString(enc).replace(/=+$/, "");
	const start = [0, 2, 3][k];
	const end = Math.floor((8 * (k + value.length)) / 6);
	return s.slice(start, end);
}

/** The value and its encodings, each one time, none shorter than MIN_FORM. */
export function forms(value: string): string[] {
	const buf = Buffer.from(value);
	const hex = buf.toString("hex");
	const all = [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), hex, hex.toUpperCase()];
	for (const k of [0, 1, 2]) for (const enc of ["base64", "base64url"] as const) all.push(base64Core(buf, k, enc));
	return [...new Set(all)].filter((f) => f.length >= MIN_FORM);
}

/** The parts of a value that most programs print without a change: 8 or more plain characters. pi does not use it. */
export const pieces = (value: string): string[] => value.match(/[A-Za-z0-9._~+/=-]{8,}/g) ?? [];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One regex for all forms, longest first, and the name of each form. */
export function matcher(entries: Entry[]): { re: RegExp; nameOf: Map<string, string>; maxLen: number } | null {
	const nameOf = new Map<string, string>();
	for (const { name, value } of entries) for (const f of forms(value)) if (!nameOf.has(f)) nameOf.set(f, name);
	if (nameOf.size === 0) return null;
	const sorted = [...nameOf.keys()].sort((a, b) => b.length - a.length);
	return { re: new RegExp(sorted.map(escape).join("|"), "g"), nameOf, maxLen: sorted[0].length };
}

export function redact(text: string, entries: Entry[]): string {
	const m = matcher(entries);
	return m ? text.replace(m.re, (f) => `[sec:${m.nameOf.get(f)}]`) : text;
}

/** A copy of x with every string redacted. */
export function redactDeep<T>(x: T, entries: Entry[]): T {
	if (typeof x === "string") return redact(x, entries) as T;
	if (Array.isArray(x)) return x.map((v) => redactDeep(v, entries)) as T;
	if (x && typeof x === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(x)) out[k] = redactDeep(v, entries);
		return out as T;
	}
	return x;
}
