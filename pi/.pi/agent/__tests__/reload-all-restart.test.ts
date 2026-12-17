import { describe, expect, it } from "vitest";
import {
  encodeLogLine,
  parentComm,
  parseLog,
  restartPlan,
  summarize,
  type RestartInput,
} from "../reload-all-lib/restart.ts";

/**
 * Restart behavior (/restart-self, /restart-all)
 *
 * pi cannot start itself again, so restartPlan() gives the commands for a
 * detached helper. The helper waits until the old pi exits, then starts
 * "pi --session <file>" in the same tmux pane:
 * - parent is a shell: type the command into the pane. A leading space
 *   keeps it out of the shell history (histignorespace).
 * - pi is the pane command (parent is the tmux server): set remain-on-exit
 *   before the exit, so the pane stays, then respawn-pane and clear it.
 * - no pane, an unknown parent (nvim :terminal), or no session file: skip;
 *   pi keeps running.
 * - the helper gives up if pi does not exit in time, so it never types
 *   into a pane where pi still runs.
 *
 * Each pi appends one log line; summarize() gives the sender's report.
 *
 * parentComm() finds the parent name on Linux (/proc) and macOS (ps, which
 * can give a path such as /bin/sh). Design: reload-all-lib/model/RestartParent.tla.
 */

const input = (o: Partial<RestartInput> = {}): RestartInput => ({
  pid: 4242,
  sessionFile: "/s/a.jsonl",
  pane: "%7",
  parent: "zsh",
  cwd: "/work",
  ...o,
});

/**
 * Runs the helper with a fake tmux, then runs the pi command that tmux got
 * (typed keys or respawn command) with a fake pi. Returns pi's argv.
 */
async function piArgsAfterRestart(helper: string): Promise<string[]> {
  const { spawnSync } = await import("node:child_process");
  const fakeTmux = `tmux() { if [ "$1" = send-keys ]; then printf '%s\\0' "$4"; elif [ "$1" = respawn-pane ]; then printf '%s\\0' "$6"; fi; }; `;
  const typed = spawnSync("sh", ["-c", fakeTmux + helper]).stdout.toString().split("\0")[0];
  const fakePi = `pi() { printf '%s\\0' "$@"; }; `;
  return spawnSync("sh", ["-c", fakePi + typed]).stdout.toString().split("\0").slice(0, -1);
}
/** No process has this pid, so the helper does not wait. */
const DEAD_PID = 999_999_999;

describe("restartPlan", () => {
  it.each(["zsh", "bash", "fish", "sh", "-zsh", "/bin/sh", "/bin/zsh"])("types the command into the pane when the parent is %s", (parent) => {
    const plan = restartPlan(input({ parent }));
    expect(plan.action).toBe("restart");
    if (plan.action !== "restart") return;
    expect(plan.setup).toEqual([]);
    expect(plan.helper).toContain("tmux send-keys -t '%7' ' pi --session '\\''/s/a.jsonl'\\''' Enter");
  });

  it("respawns the pane when pi is the pane command", () => {
    const plan = restartPlan(input({ parent: "tmux: server" }));
    expect(plan.action).toBe("restart");
    if (plan.action !== "restart") return;
    expect(plan.setup).toEqual([["tmux", "set", "-p", "-t", "%7", "remain-on-exit", "on"]]);
    expect(plan.helper).toContain("tmux respawn-pane -t '%7' -c '/work' 'pi --session '\\''/s/a.jsonl'\\'''");
    expect(plan.helper).toContain("tmux set -p -u -t '%7' remain-on-exit");
  });

  it("waits for the old pi to exit, and gives up if it does not", () => {
    const plan = restartPlan(input());
    if (plan.action !== "restart") throw new Error("expected restart");
    expect(plan.helper).toMatch(/^.*kill -0 4242.*; then exit 1; fi; /);
  });

  it.each(["zsh", "tmux: server"])("gives pi the session path as one argument (parent %s)", async (parent) => {
    const sessionFile = "/s/it's a \"b\" $x.jsonl";
    const plan = restartPlan(input({ pid: DEAD_PID, parent, sessionFile, cwd: "/w x" }));
    if (plan.action !== "restart") throw new Error("expected restart");
    expect(await piArgsAfterRestart(plan.helper)).toEqual(["--session", sessionFile]);
  });

  it("starts a new session when there is no session file", () => {
    const plan = restartPlan(input({ sessionFile: undefined }));
    if (plan.action !== "restart") throw new Error("expected restart");
    expect(plan.helper).toContain("tmux send-keys -t '%7' ' pi' Enter");
  });

  it("skips when pi is not in tmux", () => {
    expect(restartPlan(input({ pane: undefined }))).toEqual({ action: "skip", reason: "not in tmux" });
  });

  it("skips an unknown parent", () => {
    expect(restartPlan(input({ parent: "nvim" }))).toEqual({ action: "skip", reason: "parent nvim" });
  });

  it("respawns the pane when the macOS tmux server is the parent", () => {
    expect(restartPlan(input({ parent: "/opt/homebrew/bin/tmux" })).action).toBe("restart");
  });
});

describe("parentComm", () => {
  it("gives the real name of a live process on this OS", async () => {
    const { execFileSync } = await import("node:child_process");
    const ps = execFileSync("ps", ["-o", "comm=", "-p", String(process.ppid)], { encoding: "utf8" }).trim();
    expect(parentComm(process.ppid)).toBe(ps);
  });

  it("gives unknown when no process has the pid", () => {
    expect(parentComm(DEAD_PID)).toBe("unknown");
  });
});

describe("restart log", () => {
  it("reads back the lines it wrote and drops bad lines", () => {
    const a = { pid: 1, pane: "%1", action: "restart" as const };
    const b = { pid: 2, pane: "%2", action: "skip" as const, reason: "parent nvim" };
    expect(parseLog(encodeLogLine(a) + "garbage\n\n" + encodeLogLine(b))).toEqual([a, b]);
  });

  it("ends each line with a newline", () => {
    expect(encodeLogLine({ pid: 1, action: "restart" }).endsWith("\n")).toBe(true);
  });
});

describe("summarize", () => {
  it("counts each pid one time, and the last line wins", () => {
    const text = [
      { pid: 1, pane: "%1", action: "restart" as const },
      { pid: 2, pane: "%2", action: "wait" as const },
      { pid: 3, pane: "%3", action: "wait" as const },
      { pid: 3, pane: "%3", action: "restart" as const },
      { pid: 4, pane: "%2", action: "skip" as const, reason: "parent nvim" },
    ].map(encodeLogLine).join("");
    expect(summarize(parseLog(text))).toBe("2 restarted, 1 waiting (busy), 1 skipped (%2: parent nvim)");
  });

  it("names a pi with no pane by its pid", () => {
    expect(summarize([{ pid: 9, action: "skip", reason: "not in tmux" }])).toBe("1 skipped (pid 9: not in tmux)");
  });

  it("says when no pi answered", () => {
    expect(summarize([])).toBe("no pi answered");
  });
});
