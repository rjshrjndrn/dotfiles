// Per-project skill filter. Hides skills that do not apply in a project from
// the system prompt and adds one pointer line so the model can still find them.
// /skill:name commands are untouched (they come from the resource loader).
// Config: ~/.pi/agent/skill-filter.json (override: SKILL_FILTER_CONFIG).
// Debug: SKILL_FILTER_DEBUG=<dir> writes each provider payload there.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hideListFor, splitSkills, pointerLine } from "../skill-filter-lib/filter.ts";
import { loadConfig } from "../skill-filter-lib/config.ts";

const SECTION = "hidden_skills";

export default function skillFilter(pi: ExtensionAPI) {
  const home = homedir();
  const configPath = process.env.SKILL_FILTER_CONFIG ?? join(home, ".pi", "agent", "skill-filter.json");
  const warned = new Set<string>();

  pi.on("before_agent_start", (event, ctx) => {
    const { config, warning } = loadConfig(configPath);
    if (warning && !warned.has(warning)) {
      warned.add(warning);
      if (ctx.hasUI) ctx.ui.notify(warning, "warning");
      else console.error(warning);
    }

    const opts = event.systemPromptOptions;
    const { visible, hidden } = splitSkills(opts.skills ?? [], hideListFor(opts.cwd, config, home));
    opts.skills = visible;
    opts.sections = opts.sections ?? {};
    const pointer = pointerLine(hidden, home);
    if (pointer) opts.sections[SECTION] = pointer;
    else delete opts.sections[SECTION];
  });

  const debugDir = process.env.SKILL_FILTER_DEBUG;
  if (debugDir) {
    let n = 0;
    pi.on("before_provider_request", (event) => {
      mkdirSync(debugDir, { recursive: true });
      writeFileSync(join(debugDir, `payload-${process.pid}-${++n}.json`), JSON.stringify(event.payload));
    });
  }
}
