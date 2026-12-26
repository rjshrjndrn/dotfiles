// web_fetch: the text of a web page. The request leaves from the machine where the agent works.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { Extension, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import type { MachineFetcher } from "@earendil-works/pi-roam/v1/worker/environments";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";

const OPEN = "\n[web_fetch: the page ends in an open tag, comment or script. Text can be missing]";
const [MAX_PAGE, MAX_TEXT] = [10 * 1024 * 1024, 50 * 1024];
const CUT = { severity: "warn", code: "truncated", message: "web_fetch: cut. You get the first 50 KB of the text, from the first 10 MB of the page" };
const TEXT_TYPE = /^$|^text\/|[/+](x-)?(octet-stream|json|ndjson|xml|javascript|yaml|toml|sh)\b/i;
const META_CHARSET = /<meta\b[^>]*charset=["']?(?!utf-16)([\w-]+)/i; // as a browser: a page that names UTF-16 in its own letters is not UTF-16, and an unknown name is UTF-8
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " " };
const INLINE = /^(a|abbr|b|bd[io]|big|cite|code|data|del|dfn|em|font|i|ins|kbd|mark|q|r[bpt]|ruby|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var|wbr)$/i;
// No part can fail (`$`, `{0,1000}` and then all up to `>`): linear time and a small stack, also for a hostile page.
const ATTRIBUTES = `(?:=\\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$))|[^>=]+|=){0,1000}[^>]*`;
const TOKEN = new RegExp(`<!--[^]*?(?:-->|(?<open>$))|<(?<raw>script|style)(?=[\\s/>])${ATTRIBUTES}(?:>|$)[^]*?(?:(?=</\\k<raw>)|(?<open>$))|<(?=[a-z/!?])/?(?<name>[a-z][^\\s/>]*)?${ATTRIBUTES}(?:(?<link>(?<=</a)>(?=<a[\\s>]))|>|(?<open>$))`, "gi");

// shortcut: tag strip, no Markdown; upgrade if pages read badly.
function plain(html: string) {
	let pre = false;
	return html
		.replace(TOKEN, (token, ...found) => {
			const { name, link, open } = found.at(-1);
			if (open === "") return OPEN;
			if (/^pre$/i.test(name)) pre = token[1] !== "/";
			if (link && !pre) return " "; // the links of a menu
			return !name || INLINE.test(name) ? "" : "\n";
		})
		.replace(/&(?:#([xX]?[\da-fA-F]+)|(lt|gt|amp|quot|apos|nbsp));/g, (entity, number, name) =>
			name ? ENTITIES[name] : Number(`0${number}`) > 0 && Number(`0${number}`) < 0x110000 ? String.fromCodePoint(Number(`0${number}`)) : entity)
		.split("\n").map((line) => line.trimEnd()).filter(Boolean).join("\n");
}

/** `clean` takes the secrets out before a cut: after it, nobody knows the rest of one. */
async function read(answer: Response, clean: (text: string, size: number) => string) {
	const type = answer.headers.get("content-type") ?? "";
	if (!TEXT_TYPE.test(type)) {
		await answer.body?.cancel();
		throw new Error(`not text: ${type}`);
	}
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of answer.body ?? []) if (chunks.push(chunk) && (size += chunk.length) > MAX_PAGE) break;
	const page = Buffer.concat(chunks).subarray(0, MAX_PAGE);
	const html = /html/i.test(type);
	const label = /charset=["']?([\w-]+)/i.exec(type) ?? (html && META_CHARSET.exec(page.toString("latin1", 0, 1024)));
	const text = (await (async () => new TextDecoder(label ? label[1] : "utf-8"))().catch(() => new TextDecoder())).decode(page);
	if (text.includes("\0")) throw new Error(`not text: ${type}`);
	const bytes = Buffer.from(clean(html ? plain(text) : text, MAX_TEXT));
	return { text: new TextDecoder().decode(bytes.subarray(0, MAX_TEXT), { stream: true }), isCut: size > MAX_PAGE || bytes.length > MAX_TEXT };
}

/** The reason of undici is in the cause; its message says only "fetch failed" or "terminated". */
const explain = (what: string) => (error?: { cause?: { code?: string; message?: string } }) =>
	Promise.reject(error?.cause ? new Error(`${what}: ${error.cause.code ?? error.cause.message}`) : error);

export function webFetch(name: string, machine: { readonly value: MachineFetcher }, clean: (text: string, size: number) => string): Extension {
	const execute = async ({ url, timeout = 30 }: { url: string; timeout?: number }, { env }: ToolExecutionApi, context: Context) => {
		if (!/^https?:$/.test(new URL(url).protocol)) throw new Error("only http and https");
		const signal = AbortSignal.any([AbortSignal.timeout(timeout * 1000), context.abortSignal ?? []].flat());
		const answer = await machine.value.fetch(env as never, context)(url, { signal, headers: { accept: "text/markdown, */*;q=0.9" } })
			.catch(explain("fetch failed"));
		if (!answer.ok) throw new Error(`HTTP ${answer.status}, the start of the body: ${await read(answer, clean).then(({ text }) => text.slice(0, 300), () => "")}`);
		const { text, isCut } = await read(answer, clean).catch(explain("the page broke off"));
		return { output: [{ type: "text" as const, text }], ...(isCut && { diagnostics: [CUT] }) }; // `acm` cuts off the end of a text, but not this
	};
	const parameters = { type: "object", properties: { url: { type: "string" }, timeout: { type: "number", maximum: 120 } }, required: ["url"] };
	const description = "Read a web page or text file by its http or https address: at most 50 KB, HTML without tags. timeout: seconds, default 30.";
	return { name, tools: [defineTool({ name: "web_fetch", description, direct: true, parameters, outputLimits: { maxLines: MAX_TEXT }, execute } as never)] };
}
