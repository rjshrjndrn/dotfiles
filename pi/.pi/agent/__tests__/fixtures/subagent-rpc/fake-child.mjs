// A fake `pi --mode rpc` child for the Runner tests. The record order follows
// the real transcripts in this folder (a1-a3, a6).
// Usage: node fake-child.mjs <mode>. FAKE_RUN_MS sets the run time (default 50).
//   ok        runs each prompt; a prompt during a run goes into the steer queue
//   die       exits 0 after "started", with no agent_settled (a4, F5)
//   nosettle  ends the run with no agent_settled (a custom run whose start failed)
//   dialog    asks a confirm dialog before the run; the answer goes into the text
//   nostdin   closes its stdin at once, then exits after 300 ms (EPIPE in the parent)
//   custom    after the first run settles, an extension starts a second run (H2)
import { createInterface } from "node:readline";
import { closeSync } from "node:fs";

const mode = process.argv[2] ?? "ok";
const RUN_MS = Number(process.env.FAKE_RUN_MS ?? 50);
const out = (rec) => process.stdout.write(`${JSON.stringify(rec)}\n`);
const text = (t) => out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: t }], usage: {}, stopReason: "stop" } });

let streaming = false;
let queue = [];
const dialogs = new Map();

if (mode === "nostdin") {
  closeSync(0); // stdin.destroy() keeps fd 0 open, so the parent gets no EPIPE
  setTimeout(() => process.exit(0), 300);
} else {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => onLine(JSON.parse(line)));
  rl.on("close", () => process.exit(0)); // pi: EOF aborts the run, exit code 0
}

function onLine(c) {
  if (c.type === "get_state") return out({ id: c.id, type: "response", command: "get_state", success: true, data: { isStreaming: streaming, pendingMessageCount: queue.length } });
  if (c.type === "extension_ui_response") return dialogs.get(c.id)?.(c);
  if (c.type !== "prompt") return;
  if (streaming) {
    queue.push(c.message);
    out({ type: "queue_update", steering: [...queue], followUp: [] });
    return out({ id: c.id, type: "response", command: "prompt", success: true, data: { disposition: "queued" } });
  }
  out({ id: c.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
  run(c.message);
}

async function run(message) {
  streaming = true;
  out({ type: "agent_start" });
  if (mode === "die") return setTimeout(() => process.exit(0), RUN_MS);
  let answer = `answer: ${message}`;
  if (mode === "dialog") {
    const r = await new Promise((resolve) => {
      dialogs.set("d1", resolve);
      out({ type: "extension_ui_request", id: "d1", method: "confirm", title: "Allow?", message: "rm -rf" });
    });
    answer += r.cancelled ? " (dialog cancelled)" : " (dialog answered)";
  }
  await sleep(RUN_MS);
  text(answer);
  while (queue.length) {
    const taken = queue;
    queue = [];
    out({ type: "queue_update", steering: [], followUp: [] });
    await sleep(RUN_MS);
    text(`answer: ${taken.join(" + ")}`);
  }
  out({ type: "agent_end" });
  streaming = false;
  if (mode !== "nosettle") out({ type: "agent_settled", aborted: false });
  if (mode === "custom" && !customDone) {
    customDone = true; // like sendUserMessage in an agent_settled handler: no prompt response
    streaming = true;
    out({ type: "agent_start" });
    await sleep(RUN_MS);
    text("custom answer");
    out({ type: "agent_end" });
    streaming = false;
    out({ type: "agent_settled", aborted: false });
  }
}
let customDone = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
