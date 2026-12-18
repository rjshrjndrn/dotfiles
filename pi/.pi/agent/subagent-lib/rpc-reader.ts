// Parent side of a pi --mode rpc child. Pure: records go in, actions come out.
// Model: subagent-lib/model/SubagentSend.tla, reader variant "design".

export type Out = { write: Record<string, unknown> } | { close: true };
export type SendResult = { n: number; result: "ok" | "error"; why?: string };

export class RpcReader {
  constructor(private task: string) {}

  get closed(): boolean {
    throw new Error("not implemented");
  }

  start(): Out[] {
    throw new Error("not implemented");
  }

  send(_text: string): { n: number; out: Out[] } | { refused: string } {
    throw new Error("not implemented");
  }

  record(_rec: any): Out[] {
    throw new Error("not implemented");
  }

  tick(): Out[] {
    throw new Error("not implemented");
  }

  exit(): SendResult[] {
    throw new Error("not implemented");
  }
}
