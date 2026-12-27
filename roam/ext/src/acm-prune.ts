// The trigger of acm: when it asks the model to prune, and what must come before the slide. ../model/Acm.tla has the rules.
import { type Entry, isAsk, KIND, type State } from "./acm-view.ts";

/** What an ask is for: the newest question, or a newer cut that helped, of acm or of Roam. Nothing below the limit, or if the ask is there. */
export function askKey({ ask, latest, slides }: State, tokens: number, window: number | undefined, percent: number) {
	const limit = ((window ?? 0) * percent) / 100;
	// Not `tokens < limit`: without a count that is false, and each question would get an ask.
	if (limit === 0 || !(tokens >= limit)) return undefined;
	const key = slides.findLast(({ first = limit }) => first < limit)?.id ?? latest.at(-1)?.id ?? 0;
	return ask < key ? key : undefined;
}

/** The tool that must run before a slide. None without an ask that waits for its slide. */
export function missing(history: readonly Entry[]) {
	const ask = history.findLastIndex(isAsk);
	const after = history.slice(ask + 1);
	if (ask === -1 || after.some(({ kind }) => kind === `${KIND}slide`)) return undefined;
	const isMap = ({ model }: Entry) => model?.[0]?.role === "toolResult" && model[0].toolName === "acm_map" && !model[0].isError;
	if (!after.some(isMap)) return "acm_map";
	return after.some(({ kind, data }) => kind === `${KIND}pin` && (data as { add?: object[] }).add) ? undefined : "acm_pin";
}
