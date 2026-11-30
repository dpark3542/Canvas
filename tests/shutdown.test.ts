import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('server shutdown disposes Pi and persists an interrupted partial turn', { timeout: 20_000 }, async t => {
  const fixture = await createFixture();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  let closed = false;
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), customTools: fixture.customTools });
  t.after(async () => {
    if (!closed) await app.close();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    await fixture.close();
  });
  const snapshot = await app.agent.open({ cwd: fixture.cwd });
  await app.agent.command(snapshot.state!.sessionId, { type: 'prompt', message: 'slow' });
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !app.agent.view.transcript.messages.some(m => m.role === 'assistant' && m.content.some(b => b.type === 'text' && b.text.includes('streaming')))) {
    await new Promise(done => setTimeout(done, 10));
  }
  assert(app.agent.view.transcript.busy);
  assert(app.agent.view.transcript.messages.some(m => m.role === 'assistant' && m.content.some(b => b.type === 'text' && b.text.includes('streaming'))));
  await app.close(); closed = true;
  const messages = SessionManager.open(snapshot.state!.sessionFile!).buildSessionContext().messages;
  assert.equal(messages.findLast(m => m.role === 'assistant')?.stopReason, 'aborted');
});
