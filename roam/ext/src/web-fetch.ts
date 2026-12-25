// web_fetch: the text of a web page. The request leaves from the machine where the agent works.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { Extension, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import type { MachineFetcher } from "@earendil-works/pi-roam/v1/worker/environments";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";

const OPEN = "\n[web_fetch: the page ends in an open tag, comment or script. Text can be missing]";
const [MAX_PAGE, MAX_TEXT] = [10 * 1024 * 1024, 50 * 1024];
const CUT = "\n[web_fetch: cut. You get the first 50 KB of the text, from the first 10 MB of the page]";
const TEXT_TYPE = /^$|^text\/|[/+](x-)?(octet-stream|json|ndjson|xml|javascript|yaml|toml|sh)\b/i;
const META_CHARSET = /<meta\b[^>]*charset=["']?(?!utf-16)([\w-]+)/i; // as a browser: a page that names UTF-16 in its own letters is not UTF-16, and an unknown name is UTF-8
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " " };
const INLINE = /^(a|abbr|b|cite|code|del|em|font|i|ins|kbd|mark|q|s|small|span|strong|sub|sup|time|u|var|wbr)$/i;
// No part can fail (`$`, `{0,1000}` and then all up to `>`): linear time and a small stack, also for a hostile page.
const ATTRIBUTES = `(?:=\\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$))|[^>=]+|=){0,1000}[^>]*`;
const TOKEN = new RegExp(`<!--[^]*?(?:-->|$)|<(script|style)(?=[\\s/>])${ATTRIBUTES}(?:>[^]*?(?=</\\1|$)|$)|<(?=[a-z/!?])/?([a-z][^\\s/>]*)?${ATTRIBUTES}(?:>|$)`, "gi");

// shortcut: tag strip, no Markdown; upgrade if pages read badly. \ufdd0 and \ufdd1: the end and the start of an inline element.
const plain = (html: string) =>
	html
		.replace(TOKEN, (token, _script, name, at) => {
			if (at + token.length === html.length && !token.endsWith(">")) return OPEN;
			return !name ? "" : !INLINE.test(name) ? "\n" : token[1] === "/" ? "\ufdd0" : "\ufdd1";
		})
		.replace(/&(?:#([xX]?[\da-fA-F]+)|(lt|gt|amp|quot|apos|nbsp));/g, (entity, number, name) =>
			name ? ENTITIES[name] : Number(`0${number}`) > 0 && Number(`0${number}`) < 0x110000 ? String.fromCodePoint(Number(`0${number}`)) : entity)
		.replace(/(?<=[\p{L}\p{N}])\ufdd0+\ufdd1+(?=[\p{L}\p{N}])/gu, " ")
		.replace(/[\ufdd0\ufdd1]/g, "")
		.split("\n").map((line) => line.trimEnd()).filter(Boolean).join("\n");

async function read(answer: Response) {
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
	const bytes = Buffer.from(html ? plain(text) : text);
	return new TextDecoder().decode(bytes.subarray(0, MAX_TEXT), { stream: true }) + (size > MAX_PAGE || bytes.length > MAX_TEXT ? CUT : "");
}

/** The reason of undici is in the cause; its message says only "fetch failed" or "terminated". */
const explain = (what: string) => ({ message, cause }: Error & { cause?: { code?: string; message?: string } }) =>
	Promise.reject(new Error(cause ? `${what}: ${cause.code ?? cause.message}` : message));

export function webFetch(name: string, machine: { readonly value: MachineFetcher }): Extension {
	const execute = async ({ url, timeout = 30 }: { url: string; timeout?: number }, { env }: ToolExecutionApi, context: Context) => {
		if (!/^https?:$/.test(new URL(url).protocol)) throw new Error("only http and https");
		const signal = AbortSignal.any([AbortSignal.timeout(timeout * 1000), context.abortSignal ?? []].flat());
		const answer = await machine.value.fetch(env as never, context)(url, { signal, headers: { accept: "text/markdown, */*;q=0.9" } })
			.catch(explain("fetch failed"));
		if (!answer.ok) throw new Error(`HTTP ${answer.status}, the start of the body: ${(await read(answer).catch(() => "")).slice(0, 300)}`);
		return { output: [{ type: "text" as const, text: await read(answer).catch(explain("the page broke off")) }] };
	};
	const parameters = { type: "object", properties: { url: { type: "string" }, timeout: { type: "number", maximum: 120 } }, required: ["url"] };
	const description = "Read a web page or text file by its http or https address: at most 50 KB, HTML without tags. timeout: seconds, default 30.";
	return { name, tools: [defineTool({ name: "web_fetch", description, direct: true, parameters, execute } as never)] };
}
