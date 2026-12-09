import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { visibleMessages } from '../shared.ts';
import { MetadataStore, Sessions } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';
import { testPng as png } from './image.ts';

test('Codex adapter preserves images, annotations, steering, follow-ups, in-place edits and read receipts', { timeout: 30_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  async function wait(predicate: () => boolean) {
    const end = Date.now() + 10_000;
    while (!predicate()) { if (Date.now() > end) assert.fail('operation did not settle'); await new Promise(done => setTimeout(done, 10)); }
  }
  await app.metadata.update(value => ({ ...value, contextEnabled: true }));
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  const command = <T = unknown>(value: Record<string, unknown>, status?: number) => app.agent.command(state.sessionId, value as never).then(result => {
    if (status) assert.fail(`Expected status ${status}`); return result as T;
  });

  await command({ type: 'set_model', provider: 'openai', modelId: 'fixture-text' });
  await assert.rejects(() => command({ type: 'prompt', message: 'cannot see image', images: [{ type: 'image', mimeType: 'image/png', data: png }] }), /does not accept images/);
  await command({ type: 'set_model', provider: 'openai', modelId: 'fixture' });
  await command({ type: 'prompt', message: 'Assume this image is the baseline.', images: [{ type: 'image', mimeType: 'image/png', data: png }] });
  await wait(() => !app.agent.view.transcript.busy);
  const original = app.agent.view.state!.sessionFile!;
  const user = visibleMessages(app.agent.view.transcript.messages).find(message => message.role === 'user')!;
  assert.equal(user.role, 'user');
  assert(typeof user.content !== 'string' && user.content.some(block => block.type === 'image'));
  await wait(() => !!app.metadata.get().sessionContexts[original]?.some(value => value.kind === 'assumption'));

  // Change the setting after the original prompt; a branch must use what
  // is selected today, not what the source turn or app startup used.
  await command({ type: 'set_thinking_level', level: 'high' });
  await command({ type: 'goal', action: 'set', objective: 'Retain this paused goal' });
  await command({ type: 'goal', action: 'pause' });
  fixture.codex.ignoreForkSettings = true;
  const snapshot = app.agent.snapshot();
  const userPosition = visibleMessages(app.agent.view.transcript.messages).findIndex(message => message === user);
  await app.agent.rewrite(snapshot.state!.sessionId, snapshot.history.revision, userPosition, 'focus only on rewritten image');
  await wait(() => !app.agent.view.transcript.busy);
  const branch = app.metadata.get().sessionVersions?.[original]?.at(-1);
  assert(branch && branch !== original);
  assert.equal(app.agent.view.state!.sessionFile, original);
  const rewritten = visibleMessages(app.agent.view.transcript.messages).find(message => message.role === 'user');
  assert(rewritten?.role === 'user' && typeof rewritten.content !== 'string');
  assert(rewritten.content.some(block => block.type === 'text' && block.text === 'focus only on rewritten image'));
  assert(rewritten.content.some(block => block.type === 'image'));
  assert.equal(app.agent.view.state!.thinkingLevel, 'high');
  assert.equal(app.agent.view.goal?.threadId, original);
  assert.equal(app.agent.view.goal?.status, 'paused');
  assert.equal(app.agent.view.goal?.objective, 'Retain this paused goal');
  const nativeSettings = await fixture.codex.request<{ reasoningEffort: string }>('thread/resume', { threadId: branch });
  assert.equal(nativeSettings.reasoningEffort, 'high');
  assert.equal(app.metadata.get().lastSession, original);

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

  // Discovery after a process restart uses only durable metadata and Codex.
  const restoredMetadata = new MetadataStore(app.metadata.path);
  await restoredMetadata.load();
  const restoredSessions = new Sessions(fixture.cwd, restoredMetadata, fixture.codex);
  assert.deepEqual((await restoredSessions.list()).map(item => [item.path, item.id]), [[original, branch]]);
  assert.equal((await restoredSessions.requireKnown(original)).id, branch);
  await assert.rejects(() => restoredSessions.requireKnown(branch), /not available/);
  await app.metadata.flush(); // Completion receipts are written asynchronously.
  const receipt = app.metadata.get().sessionActivity?.[original];
  assert(receipt && receipt.completed > 0);
  await app.agent.markRead(original, receipt.completed);
  assert.equal(app.metadata.get().sessionActivity?.[original]?.read, receipt.completed);
  await app.agent.deleteChat(original);
  const deleted = fixture.requests.filter(request => request.method === 'thread/delete').map(request => (request.params as { threadId: string }).threadId);
  assert.deepEqual(deleted, [original, branch]);
});
