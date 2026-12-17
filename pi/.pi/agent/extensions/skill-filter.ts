// Skill filter. Lists only skills inside the work dir (plus alwaysLoad names),
// hides the rest from the system prompt, and gives the model a skill_search
// tool (BM25) to find hidden skills. /skill:name commands are untouched.
// Config: ~/.pi/agent/skill-filter.json (override: SKILL_FILTER_CONFIG).
//   A missing file is valid. A broken file throws at load, so pi exits 1.
// Debug: SKILL_FILTER_DEBUG=<dir> writes each provider payload there.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { alwaysLoadFor, selectSkills, pointerLine, formatHits, unknownNames } from "../skill-filter-lib/filter.ts";
import { loadStrictConfig } from "../skill-filter-lib/config.ts";
import { buildIndex, searchSkills, type SkillIndex } from "../skill-filter-lib/search.ts";

const SECTION = "hidden_skills";

export default function skillFilter(pi: ExtensionAPI) {
  const home = homedir();
  const configPath = process.env.SKILL_FILTER_CONFIG ?? join(home, ".pi", "agent", "skill-filter.json");
  const config = loadStrictConfig(configPath);
  const warned = new Set<string>();
  let index: SkillIndex = buildIndex([]);

  pi.on("before_agent_start", (event, ctx) => {
    const opts = event.systemPromptOptions;
    const skills = opts.skills ?? [];
    const keep = alwaysLoadFor(opts.cwd, config, home);

    for (const name of unknownNames(keep, skills)) {
      if (warned.has(name)) continue;
      warned.add(name);
      const msg = `skill-filter: alwaysLoad name "${name}" in ${configPath} matches no installed skill`;
      if (ctx.hasUI) ctx.ui.notify(msg, "warning");
      else console.error(msg);
    }

    const { visible, hidden } = selectSkills(skills, opts.cwd, keep);
    const searchable = hidden.filter((s) => !s.disableModelInvocation);
    index = buildIndex(searchable);
    opts.skills = visible;
    opts.sections = opts.sections ?? {};
    const pointer = pointerLine(searchable);
    if (pointer) opts.sections[SECTION] = pointer;
    else delete opts.sections[SECTION];
  });

  pi.registerTool({
    name: "skill_search",
    exposure: "deferred",
    label: "Skill Search",
    description:
      "Search the skills that are hidden in this project by plain words about the task. " +
      "Returns the best matches with name, score, SKILL.md path and description. Read the SKILL.md to use a skill.",
    parameters: Type.Object({
      query: Type.String({ description: "Plain words about the task, e.g. 'youtube transcript' or 'swing breakout scan'" }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Most results (default 5)" })),
    }),
    async execute(_toolCallId, params) {
      const hits = searchSkills(index, params.query, params.limit ?? 5);
      return { content: [{ type: "text", text: formatHits(params.query, hits, home) }], details: { hits: hits.length } };
    },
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
