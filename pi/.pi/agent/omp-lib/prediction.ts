/** OMP prediction: pure logic for the next-message ghost text (no SDK, no terminal). */

export const SKIP_REPLY = "NO_PREDICTION";
const MAX_LENGTH = 500;
const TAGS = /<\/?composer-prediction>/g;
const WRAPPING_QUOTES = /^(["'`\u201c])(.*)(["'`\u201d])$/;

/** The one line the input box shows for a model reply, or undefined when there is nothing to show. */
export function parsePrediction(reply: string): string | undefined {
	let text = reply.replace(TAGS, " ").replace(/\s+/g, " ").trim();
	const quoted = WRAPPING_QUOTES.exec(text);
	if (quoted) text = quoted[2].trim();
	if (!text || text.includes(SKIP_REPLY) || text.length > MAX_LENGTH) return undefined;
	return text;
}
