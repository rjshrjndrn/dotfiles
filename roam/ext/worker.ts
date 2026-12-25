// The ports, in a fixed order: a later one wraps an earlier one. Delete a line to turn a port off.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import type { Extension } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { extPlugin } from "./plugin.ts";
import { acm } from "./src/acm.ts";
import { intent } from "./src/intent.ts";
import { skillFilter } from "./src/skill-filter.ts";
import { todo } from "./src/todo.ts";
import { safe } from "./src/user.ts";

export default defineFacet((host) => {
	contribute(host, extPlugin.id("ports"), (self) => {
		const plugins = self.registry(HarnessPlugins);
		const ports: Record<string, (name: string) => Extension> = {
			intent: (name) => intent(name, () => plugins.value.values()),
			todo,
			"skill-filter": skillFilter,
			acm: (name) => acm(name),
		};
		const made = Object.entries(ports).flatMap(([port, make]) => safe(port, () => [make(extPlugin.id(port))], []));
		self.contribute(HarnessPlugins, made);
	});
});
