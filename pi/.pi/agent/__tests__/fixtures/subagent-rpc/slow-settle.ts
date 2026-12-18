// Test extension for record.mjs (a6): an agent_settled handler that awaits
// I/O, so the window between isStreaming=false and the agent_settled record
// is real. Some user extensions can do this, so the model allows it.
export default function (pi: any) {
  pi.on("agent_settled", async () => {
    await new Promise((r) => setTimeout(r, 2000));
  });
}
