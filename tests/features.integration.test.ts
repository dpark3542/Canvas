import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { visibleMessages } from '../shared.ts';
import { createFixture } from './fixture.ts';
import { testPng as png } from './image.ts';

test('Codex adapter preserves images, annotations, steering, follow-ups, rewrite branches and read receipts', { timeout: 30_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  async function wait(predicate: () => boolean) {
    const end = Date.now() + 10_000;
    while (!predicate()) { if (Date.now() > end) assert.fail('operation did not settle'); await new Promise(done => setTimeout(done, 10)); }
  }
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  const command = <T = unknown>(value: Record<string, unknown>, status?: number) => app.agent.command(state.sessionId, value as never).then(result => {
    if (status) assert.fail(`Expected status ${status}`); return result as T;
  });

  await command({ type: 'set_model', provider: 'openai', modelId: 'fixture-text' });
  await assert.rejects(() => command({ type: 'prompt', message: 'cannot see image', images: [{ type: 'image', mimeType: 'image/png', data: png }] }), /does not accept images/);
  await command({ type: 'set_model', provider: 'openai', modelId: 'fixture' });
  await command({ type: 'prompt', message: 'focus only on this image', images: [{ type: 'image', mimeType: 'image/png', data: png }] });
  await wait(() => !app.agent.view.transcript.busy);
  const original = app.agent.view.state!.sessionFile!;
  const user = visibleMessages(app.agent.view.transcript.messages).find(message => message.role === 'user')!;
  assert.equal(user.role, 'user');
  assert(typeof user.content !== 'string' && user.content.some(block => block.type === 'image'));
  assert(app.metadata.get().sessionContexts[original]?.some(value => value.kind === 'focus'));

  const snapshot = app.agent.snapshot();
  const userPosition = visibleMessages(app.agent.view.transcript.messages).findIndex(message => message === user);
  await app.agent.rewrite(snapshot.state!.sessionId, snapshot.history.revision, userPosition, 'focus only on rewritten image');
  await wait(() => !app.agent.view.transcript.busy);
  const branch = app.agent.view.state!.sessionFile!;
  assert.notEqual(branch, original);
  assert(visibleMessages(app.agent.view.transcript.messages).some(message => message.role === 'user' && message.edited));

  const id = app.agent.view.state!.sessionId;
  await app.agent.command(id, { type: 'prompt', message: 'thinking-live' });
  await wait(() => app.agent.view.transcript.busy);
  const steered = await app.agent.command(id, { type: 'prompt', message: 'Use this new direction.', streamingBehavior: 'steer' });
  assert.deepEqual(steered, { disposition: 'steered' });
  const followUp = await app.agent.command(id, { type: 'prompt', message: 'Continue afterward.', streamingBehavior: 'followUp' });
  assert.deepEqual(followUp, { disposition: 'followUp' });
  await wait(() => app.agent.view.state!.pendingMessageCount === 1);
  const restored = await app.agent.dequeue(id, app.agent.view.transcript.queued.followUp[0].id);
  assert.match(restored.message, /Continue afterward/);
  fixture.releaseThoughts();
  await wait(() => !app.agent.view.transcript.busy);

  const receipt = app.metadata.get().sessionActivity?.[branch];
  assert(receipt && receipt.completed > 0);
  await app.agent.markRead(branch, receipt.completed);
  assert.equal(app.metadata.get().sessionActivity?.[branch]?.read, receipt.completed);
});
