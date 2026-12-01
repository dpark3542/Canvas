import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('an app-server disconnect ends a visible turn with a recoverable error', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'slow' });
  for (let index = 0; index < 100 && !app.agent.view.transcript.busy; index++) await new Promise(resolve => setTimeout(resolve, 10));
  assert(app.agent.view.transcript.busy);

  fixture.codex.crash('Codex test transport ended.');
  assert.equal(app.agent.view.transcript.busy, false);
  const assistant = app.agent.view.transcript.messages.findLast(message => message.role === 'assistant');
  assert.equal(assistant?.role, 'assistant');
  if (assistant?.role === 'assistant') {
    assert.equal(assistant.stopReason, 'error');
    assert.match(assistant.errorMessage ?? '', /transport ended/);
  }
});
