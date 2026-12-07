import { CodexAppServer } from '../server/codex.ts';

export function approvalTransportFixture() {
  const rpc = new CodexAppServer({ cwd: process.cwd() });
  const transport = rpc as unknown as {
    child: { stdin: { writable: boolean } }; handle(message: unknown): void;
    send(message: unknown): void; fail(error: Error): void;
  };
  const sent: unknown[] = [];
  transport.child = { stdin: { writable: true } };
  transport.send = message => { sent.push(message); };
  return { rpc, transport, sent };
}
