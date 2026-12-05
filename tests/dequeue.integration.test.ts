import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { messageText } from '../shared.ts';
import { createFixture } from './fixture.ts';
import { testPng } from './image.ts';

async function runningFixture(t: import('node:test').TestContext) {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'ui');
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const { sessionId } = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(sessionId, { type: 'prompt', message: 'thinking-live' });
  return { fixture, app, sessionId, dataDir };
}
const png = { type: 'image' as const, mimeType: 'image/png', data: testPng };

test('restoring a follow-up by ID preserves its image and leaves duplicate-text entries queued', async t => {
  const { fixture, app, sessionId } = await runningFixture(t);
  await app.agent.command(sessionId, { type: 'prompt', message: 'Same caption', images: [png], streamingBehavior: 'followUp' });
  await app.agent.command(sessionId, { type: 'prompt', message: 'Same caption', images: [png], streamingBehavior: 'followUp' });
  await app.agent.command(sessionId, { type: 'prompt', message: 'Leave this queued', streamingBehavior: 'followUp' });
  const original = app.agent.view.transcript.queued.followUp;
  assert.equal(original.length, 3);
  assert.equal(original[0].text, 'Same caption\n[Attachment]');
  assert.equal(original[1].text, original[0].text);
  assert.notEqual(original[0].id, original[1].id);

  await assert.rejects(app.agent.dequeue(sessionId, 'not-queued'), /already started or been removed/);
  assert.deepEqual(await app.agent.dequeue(sessionId, original[1].id), { message: 'Same caption', images: [png] });
  assert.deepEqual(app.agent.view.transcript.queued.followUp, [original[0], original[2]]);
  assert.deepEqual(fixture.requests.filter(event => event.method === 'thread/queue/delete').map(event => event.params),
    [{ threadId: sessionId, queuedSubmissionId: original[1].id }]);

  fixture.releaseThoughts();
  // Let Codex advance its own remaining follow-ups after the held turn.
  for (let attempt = 0; attempt < 100 && !app.agent.view.transcript.messages.some(m => m.role === 'assistant' && messageText(m).includes('Fixture reply: Leave this queued')); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert(app.agent.view.transcript.messages.some(m => m.role === 'assistant' && messageText(m).includes('Fixture reply: Leave this queued')));
});

test('restoring an unsupported native attachment leaves the submission in the queue', async t => {
  const { fixture, app, sessionId } = await runningFixture(t);
  const path = join(fixture.cwd, 'outside.png');
  await writeFile(path, Buffer.from(testPng, 'base64'));
  const { queuedSubmission: { id } } = await fixture.codex.request<{ queuedSubmission: { id: string } }>('thread/queue/add', {
    threadId: sessionId, clientUserMessageId: 'external', input: [{ type: 'text', text: 'External file' }, { type: 'localImage', path }],
  });
  await assert.rejects(app.agent.dequeue(sessionId, id), /cannot restore.*still queued/);
  assert.deepEqual(app.agent.view.transcript.queued.followUp, [{ id, text: 'External file\n[Attachment]' }]);
  assert(!fixture.requests.some(event => event.method === 'thread/queue/delete'));
});

test('restoring an attachment does not follow a symlink out of the Canvas attachment folder', { skip: process.platform === 'win32' }, async t => {
  const { fixture, app, sessionId, dataDir } = await runningFixture(t);
  const outside = join(fixture.cwd, 'outside.png'), attachments = join(dataDir, 'attachments'), path = join(attachments, 'redirect.png');
  await writeFile(outside, Buffer.from(testPng, 'base64'));
  await mkdir(attachments, { recursive: true });
  await symlink(outside, path);
  const { queuedSubmission: { id } } = await fixture.codex.request<{ queuedSubmission: { id: string } }>('thread/queue/add', {
    threadId: sessionId, clientUserMessageId: 'external', input: [{ type: 'localImage', path }],
  });
  await assert.rejects(app.agent.dequeue(sessionId, id), /cannot restore.*still queued/);
  assert(!fixture.requests.some(event => event.method === 'thread/queue/delete'));
});

test('restoring the last follow-up does not delay settlement of the active turn', async t => {
  const { fixture, app, sessionId } = await runningFixture(t);
  await app.agent.command(sessionId, { type: 'prompt', message: 'Take this out', streamingBehavior: 'followUp' });
  const [{ id }] = app.agent.view.transcript.queued.followUp;
  assert.deepEqual(await app.agent.dequeue(sessionId, id), { message: 'Take this out', images: [] });
  assert(app.agent.view.transcript.busy);
  fixture.releaseThoughts();
  // The native hand-off timeout is 15 seconds; a removed follow-up must not use it.
  for (let attempt = 0; attempt < 100 && app.agent.view.transcript.busy; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(app.agent.view.transcript.busy, false);
});
