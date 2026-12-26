// prediction: the model ends its answer with the likely next message of the person. pi-roam-tui shows it as grey text (tui/src/deny.mjs).
import { until } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Extension } from "@earendil-works/pi-roam/v1/worker";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type * as Prediction from "../../../pi/.pi/agent/omp-lib/prediction.ts";
import { library } from "./user.ts";

type Settings = Parameters<typeof until<SessionSettings | null | undefined>>[0];

/** The answer of a subagent goes to an agent, not to a person. */
export function prediction(name: string, settings: Settings): Extension {
	const { NEXT_RULE } = library("omp-lib/prediction.ts") as typeof Prediction;
	const text = NEXT_RULE.trim();
	return {
		name,
		sections: [{
			key: "next_message",
			render: async ({ conversationId }, context) => {
				const now = await until(settings, (value) => value?.known === true, context);
				return now?.known && now.main === conversationKey(conversationId) ? text : undefined;
			},
		}],
	};
}
