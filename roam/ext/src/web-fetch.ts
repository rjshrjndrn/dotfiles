// web_fetch: the text of a web page. The request leaves from the machine where the agent works.
import type { Context } from "@earendil-works/pi-roam/v1";
import type { Extension, ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import type { MachineFetcher } from "@earendil-works/pi-roam/v1/worker/environments";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";

const [MAX_PAGE, MAX_TEXT] = [10 * 1024 * 1024, 50 * 1024];
const CUT = "\n[web_fetch: cut. You get the first 50 KB of the text, from the first 10 MB of the page]";
const TEXT_TYPE = /^$|^text\/|[/+](x-)?(octet-stream|json|ndjson|xml|javascript|yaml|toml|sh)\b/i;
const META_CHARSET = /<meta\b[^>]*charset=["']?(?!utf-16)([\w-]+)/i; // a page that names UTF-16 in its own letters is not UTF-16
const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", "#39": "'", "#x27": "'", nbsp: " " };

// shortcut: tag strip, no Markdown; upgrade if pages read badly. `|$`: 1 search for a missing end, not 1 from each start.
const plain = (html: string) =>
	html
		.replace(/<!--[^]*?(-->|$)|<(script|style)\b[^]*?(?=<\/\2|$)/gi, "")
		.replace(/<\/?(a|abbr|b|cite|code|del|em|font|i|ins|kbd|mark|q|s|small|span|strong|sub|sup|time|u|var|wbr)\b[^>]*(>|$)/gi, "")
		.replace(/<[a-z/!?][^>]*(>|$)/gi, "\n")
		.replace(/&(lt|gt|amp|quot|apos|nbsp|#39|#x27);/g, (_entity, name) => ENTITIES[name])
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
	// As a browser: UTF-8 for a name that nobody knows.
	const decoder = await (async () => new TextDecoder(label ? label[1] : "utf-8"))().catch(() => new TextDecoder());
	const text = decoder.decode(page);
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
