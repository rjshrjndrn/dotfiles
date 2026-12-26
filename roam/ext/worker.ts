// The ports, in a fixed order: a later one wraps an earlier one. Delete a line to turn a port off.
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess, type Extension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { MachineFetches } from "@earendil-works/pi-roam/v1/worker/environments";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { Secrets, Shell } from "./contract.ts";
import { extPlugin } from "./plugin.ts";
import { acm } from "./src/acm.ts";
import { notes } from "./src/acm-notes.ts";
import { recall } from "./src/acm-recall.ts";
import { intent } from "./src/intent.ts";
import { lsp } from "./src/lsp.ts";
import { prediction } from "./src/prediction.ts";
import { cleanStart, opener, sec, secIsOff, secrets, withoutSecrets } from "./src/sec.ts";
import { shell } from "./src/shell.ts";
import { skillFilter } from "./src/skill-filter.ts";
import { todo } from "./src/todo.ts";
import { safe } from "./src/user.ts";
import { webFetch } from "./src/web-fetch.ts";

export default defineFacet((host) => {
	contribute(host, extPlugin.id("ports"), (self) => {
		const plugins = self.registry(HarnessPlugins);
		const runtime = self.registry(WorkerRuntime);
		const project = notes(self);
		const ports: Record<string, (name: string) => Extension> = {
			intent: (name) => intent(name, () => plugins.value.values()),
			todo,
			"skill-filter": skillFilter,
			acm: (name) => acm(name, recall(withoutSecrets, () => runtime.value?.dir, undefined, project.all, project.folder), undefined, project, opener(self.registry(SessionHarness), self.registry(SessionSettings))),
			sec,
			lsp: (name) => lsp(name, self, withoutSecrets),
			"web-fetch": (name) => webFetch(name, self.registry(MachineFetches), cleanStart),
			prediction: (name) => prediction(name, self.registry(SessionSettings)),
		};
		const made = Object.entries(ports).flatMap(([port, make]) => safe(port, () => [make(extPlugin.id(port))], port === "sec" ? [secIsOff(extPlugin.id(port))] : []));
		self.contribute(HarnessPlugins, made);
	});
	host.serve(Secrets, (_params, _principal, _admitted, self) => secrets(opener(self.registry(SessionHarness), self.registry(SessionSettings))), { admit: admitBySessionAccess(Secrets) });
	host.serve(Shell, (_params, principal, _admitted, self) => {
		const output = self.events<{ id: string; text: string }>();
		const person = principal.kind === "person" ? principal.person : undefined;
		return { output: () => output, run: shell(opener(self.registry(SessionHarness), self.registry(SessionSettings)), person, (value) => output.emit(value)) };
	}, { admit: admitBySessionAccess(Shell) });
});
