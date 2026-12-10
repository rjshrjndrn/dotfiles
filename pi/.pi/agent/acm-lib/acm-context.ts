/**
 * Build the <acm-context> block that goes into the first user message.
 *
 * The block sits near the start of the prompt, so any byte change here
 * re-writes the prompt cache for the whole conversation. Keep it a pure
 * function of state that changes rarely: no counters, no per-turn data.
 */

export interface AcmContextInput {
  /** True while a slide is active (older context was removed). */
  sliding: boolean;
  /** Project briefing, set once at session start. */
  briefing: string;
}

export function buildAcmContext({ sliding, briefing }: AcmContextInput): string {
  return [
    `<acm-context>`,
    `ACM manages this context. Old tool results can be cleared to stubs. Large external tool results are saved to disk.`,
    sliding ? `Earlier context was slid away. For prior conversation, decisions, or file content: use acm_recall(query: "keywords").` : ``,
    `Thinking blocks are stripped from older turns.`,
    `When you see a [cached: /path/...] stub, you MUST read the file (bash head/rg/grep) to get the actual content. Do NOT skip or guess.`,
    `For file content: prefer \`bash rg/grep\` on source files over Read. Use Read as fallback.`,
    `To search earlier session history: acm_recall(query: "keywords").`,
    `Do NOT guess cleared content.`,
    briefing,
    `</acm-context>`,
  ].filter(Boolean).join("\n");
}
