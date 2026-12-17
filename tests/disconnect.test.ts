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


test('after native transport loss the next explicit prompt rejoins the same thread and is sent once', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const session = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(session, { type: 'prompt', message: 'no-tool-held' });
  await new Promise(resolve => setTimeout(resolve, 100));
  fixture.codex.crash('Fixture native transport dropped.', true);
  assert(!app.agent.snapshot().transcript.busy);
  const before = fixture.requests.length;
  await app.agent.command(session, { type: 'prompt', message: 'explicit new prompt' });
  const deadline = Date.now() + 4000;
  while (app.agent.snapshot().transcript.busy) {
    assert(Date.now() < deadline);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const calls = fixture.requests.slice(before);
  assert(calls.some(r => r.method === 'thread/resume' && (r.params as {threadId?: string}).threadId === session));
  assert.equal(calls.filter(r => r.method === 'turn/start').length, 1);
  assert(calls.filter(r => r.method === 'turn/start').every(r => JSON.stringify(r.params).includes('explicit new prompt')));
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
  assert.equal(app.agent.snapshot().state?.sessionId, session);
  assert(app.agent.snapshot().transcript.messages.some(message => message.role === 'assistant' && message.content.some(block => block.type === 'text' && block.text === 'Fixture reply: explicit new prompt')));
});
