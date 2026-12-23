// Pure: which line a /task-log entry shows. No SDK imports.
import type { Activity } from "../../omp-lib/line.ts";

/** Entries are append only: a run writes "start" (live line) and "end" (line after reload). */
export type LogData = Activity & { run?: string; phase?: "start" | "end" };

export function view(data: LogData, live: Map<string, Activity>): Activity | undefined {
  if (data.phase === "start") return live.get(data.run!);
  if (data.phase === "end" && live.has(data.run!)) return undefined;
  return data;
}

/** "+ A, C · ~ B": "+" new blocks, "~" changed blocks. The space keeps the mark off the key. */
export const logLabel = (added: string[], updated: string[]): string =>
  [added.length ? `+ ${added.join(", ")}` : "", updated.length ? `~ ${updated.join(", ")}` : ""]
    .filter(Boolean)
    .join(" · ");
