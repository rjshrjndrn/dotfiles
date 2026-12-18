// Parent side of a pi --mode rpc child. Pure: records go in, actions come out.
// Model: subagent-lib/model/SubagentSend.tla, reader variant "design".
// stdin EOF aborts a run in the child, so stdin closes only after a
// get_state answer "not streaming" while no send waits for its response.

export type Out = { write: Record<string, unknown> } | { close: true };
export type SendResult = { n: number; result: "ok" | "error"; why?: string };

type Send = { st: "written" | "queued" | "started" | "handled" | "failed" | "done"; why?: string };

const SEND_PREFIX = /^\[send (\d+)\] /;
// rpc mode sets hasUI: these dialogs wait for an answer and would block the run (R2).
const DIALOGS = new Set(["select", "confirm", "input", "editor"]);

export class RpcReader {
  private sends: Send[] = [];
  private lastQ = new Set<number>(); // send numbers in the last queue_update
  private probeId: string | undefined; // the get_state that has no answer yet
  private probes = 0;
  private want = false; // a trigger came: probe when no send is due
  private isClosed = false;
  private exited = false;

  constructor(private task: string) {}

  get closed(): boolean {
    return this.isClosed;
  }

  start(): Out[] {
    return [this.write(this.task)];
  }

  send(text: string): { n: number; out: Out[] } | { refused: string } {
    if (this.exited) return { refused: "the child has exited" };
    if (this.isClosed) return { refused: "the child stdin is closed" };
    const out = this.write(text);
    return { n: this.sends.length - 1, out: [out] };
  }

  record(rec: any): Out[] {
    if (rec?.type === "response" && rec.command === "prompt") this.onPrompt(rec);
    else if (rec?.type === "queue_update") this.onQueue(rec);
    else if (rec?.type === "agent_settled") this.want = true;
    else if (rec?.type === "response" && rec.command === "get_state") return this.onState(rec);
    else if (rec?.type === "extension_ui_request" && DIALOGS.has(rec.method) && !this.isClosed && !this.exited)
      return [{ write: { type: "extension_ui_response", id: rec.id, cancelled: true } }];
    return this.maybeProbe();
  }

  tick(): Out[] {
    this.want = true;
    return this.maybeProbe();
  }

  exit(): SendResult[] {
    this.exited = true;
    return this.sends.map((s, n): SendResult => {
      switch (s.st) {
        case "done":
        case "handled":
          return { n, result: "ok" };
        case "failed":
          return { n, result: "error", why: `failed: ${s.why}` };
        case "written":
          return { n, result: "error", why: "no response from the child" };
        default:
          return this.lastQ.has(n)
            ? { n, result: "error", why: "still in the child queue at the exit" }
            : { n, result: "error", why: "the run did not finish before the exit" };
      }
    });
  }

  private write(text: string): Out {
    const n = this.sends.length;
    this.sends.push({ st: "written" });
    return { write: { id: String(n), type: "prompt", message: `[send ${n}] ${text}`, streamingBehavior: "steer" } };
  }

  private due(): boolean {
    return this.sends.some((s) => s.st === "written");
  }

  private onPrompt(rec: any): void {
    const s = this.sends[Number(rec.id)];
    if (!s || s.st !== "written") return;
    if (!rec.success) {
      s.st = "failed";
      s.why = String(rec.error ?? "unknown error");
      this.want = true;
      return;
    }
    const d = rec.data?.disposition;
    if (d === "handled") {
      s.st = "handled";
      this.want = true;
    } else s.st = d === "queued" ? "queued" : "started";
  }

  private onQueue(rec: any): void {
    this.lastQ = new Set();
    for (const m of [...(rec.steering ?? []), ...(rec.followUp ?? [])]) {
      const hit = SEND_PREFIX.exec(String(m));
      if (hit) this.lastQ.add(Number(hit[1]));
    }
  }

  private onState(rec: any): Out[] {
    if (rec.id !== this.probeId) return [];
    this.probeId = undefined;
    if (rec.data?.isStreaming !== false || this.due() || this.isClosed) return [];
    for (const [n, s] of this.sends.entries()) {
      if ((s.st === "queued" || s.st === "started") && !this.lastQ.has(n)) s.st = "done";
    }
    this.isClosed = true;
    return [{ close: true }];
  }

  private maybeProbe(): Out[] {
    if (!this.want || this.probeId || this.isClosed || this.exited || this.due()) return [];
    this.want = false;
    this.probeId = `get_state-${++this.probes}`;
    return [{ write: { id: this.probeId, type: "get_state" } }];
  }
}
