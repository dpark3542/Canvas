import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { createCanvasServer } from '../server/index.ts';
import { MetadataStore } from '../server/sessions.ts';
import { visibleMessages, type Snapshot } from '../shared.ts';
import { createFixture } from './fixture.ts';
import { testPng as png } from './image.ts';

test('native branch edits, fork vetoes, image/annotation input and durable read receipts', { timeout: 60_000 }, async t => {
  const fixture = await createFixture();
  const previous = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), customTools: fixture.customTools });
  t.after(async () => { await app.close(); await fixture.close(); if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
  const origin = app.url;
  const connected = await fetch(origin + '/api/connect', { method: 'POST', headers: { Origin: origin, 'X-Canvas-Request': '1', Authorization: `Bearer ${app.token}` } });
  const cookie = connected.headers.get('set-cookie')!.split(';')[0];
  async function request<T = any>(path: string, input: unknown, status = 200): Promise<T> {
    const response = await fetch(origin + path, { method: 'POST', headers: { Cookie: cookie, Origin: origin, 'X-Canvas-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value;
  }
  async function wait(predicate: () => boolean) {
    const deadline = Date.now() + 10000;
    while (!predicate()) { if (Date.now() > deadline) assert.fail('Native operation did not settle'); await new Promise(done => setTimeout(done, 10)); }
  }
  const prompt = (message: string, extra = {}) => request('/api/command', { sessionId: app.agent.view.state!.sessionId, command: { type: 'prompt', message, ...extra } });
  const open = await request<Pick<Snapshot, 'state'>>('/api/new', { cwd: fixture.cwd });
  await prompt('rich use-tool'); await wait(() => !app.agent.view.transcript.busy);
  const originalPath = open.state!.sessionFile!;
  await request('/api/rename', { path: originalPath, name: 'Original conversation' });
  const original = await readFile(originalPath, 'utf8');
  let snapshot = app.agent.snapshot();
  const answerPosition = visibleMessages(app.agent.view.transcript.messages).findLastIndex(m => m.role === 'assistant');
  const blockedAssistant = await request('/api/rewrite', { sessionId: snapshot.state!.sessionId, revision: snapshot.history.revision, position: answerPosition, text: 'Must not edit Pi' }, 400);
  assert.match(blockedAssistant.error, /Only your messages/);
  assert.equal(app.agent.view.state!.sessionFile, originalPath);
  assert.equal(await readFile(originalPath, 'utf8'), original);

  snapshot = app.agent.snapshot();
  await request('/api/rewrite', { sessionId: snapshot.state!.sessionId, revision: snapshot.history.revision, position: 0, text: 'Edited prompt' });
  await wait(() => !app.agent.view.transcript.busy);
  const userBranch = app.agent.view.state!.sessionFile!;
  assert.notEqual(userBranch, originalPath);
  assert.equal(SessionManager.open(userBranch).getHeader()!.parentSession, originalPath);
  assert(SessionManager.open(userBranch).buildSessionContext().messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('Edited prompt')));
  assert.equal(await readFile(originalPath, 'utf8'), original);
  const userBranchBytes = await readFile(userBranch, 'utf8');
  snapshot = app.agent.snapshot();
  const responsePosition = visibleMessages(app.agent.view.transcript.messages).findLastIndex(m => m.role === 'assistant');
  const blockedReply = await request('/api/rewrite', { sessionId: snapshot.state!.sessionId, revision: snapshot.history.revision, position: responsePosition, text: 'Your revised reply.' }, 400);
  assert.match(blockedReply.error, /Only your messages/);
  assert.equal(app.agent.view.state!.sessionFile, userBranch);
  assert.equal(await readFile(userBranch, 'utf8'), userBranchBytes);

  await request('/api/open', { path: originalPath });
  snapshot = app.agent.snapshot();
  const owner = visibleMessages(app.agent.view.transcript.messages).findIndex(m => m.role === 'assistant' && m.content.some(b => b.type === 'toolCall'));
  const blockedTool = await request('/api/rewrite', { sessionId: snapshot.state!.sessionId, revision: snapshot.history.revision, position: owner, toolCallId: 'read-fixture', text: 'Manually corrected tool output' }, 400);
  assert.match(blockedTool.error, /Only your messages/);
  assert.equal(await readFile(originalPath, 'utf8'), original);

  await request('/api/new', { cwd: fixture.cwd });
  await prompt('', { annotations: [{ quote: 'Selected sentence', comment: 'Please simplify this.', source: 'Pi message · 3' }] });
  await wait(() => !app.agent.view.transcript.busy);
  const notePath = app.agent.view.state!.sessionFile!;
  assert(JSON.stringify(SessionManager.open(notePath).buildSessionContext().messages).includes('Please simplify this.'));
  await wait(() => !!app.metadata.get().sessionActivity?.[notePath]?.completed);
  const first = app.metadata.get().sessionActivity![notePath];
  assert.equal(first.read, 0, 'The server cannot assume an unseen completion was read.');
  await request('/api/read', { path: notePath, completed: first.completed - 1 });
  assert.equal(app.metadata.get().sessionActivity![notePath].read, 0);
  await request('/api/read', { path: notePath, completed: first.completed });
  assert.equal(app.metadata.get().sessionActivity![notePath].read, first.completed);
  await request('/api/command', { sessionId: app.agent.view.state!.sessionId, command: { type: 'set_model', provider: 'canvas-test', modelId: 'fixture-text' } });
  const callsBeforeImage = fixture.requests.length;
  await request('/api/command', { sessionId: app.agent.view.state!.sessionId, command: { type: 'prompt', message: 'This model cannot see images.', images: [{ type: 'image', mimeType: 'image/png', data: png }] } }, 409);
  assert.equal(fixture.requests.length, callsBeforeImage);
  await request('/api/command', { sessionId: app.agent.view.state!.sessionId, command: { type: 'set_model', provider: 'canvas-test', modelId: 'fixture' } });
  await prompt('Look at this image.', { images: [{ type: 'image', mimeType: 'image/png', data: png }] });
  await wait(() => !app.agent.view.transcript.busy);
  const messages = SessionManager.open(notePath).buildSessionContext().messages;
  assert(messages.some(m => m.role === 'user' && Array.isArray(m.content) && m.content.some(b => b.type === 'image')), JSON.stringify({ messages, live: app.agent.view.transcript.messages }).slice(-5000));
  assert(JSON.stringify(fixture.requests.at(-1)).includes('data:image/'));
  await wait(() => app.metadata.get().sessionActivity![notePath].completed > first.completed);
  await request('/api/read', { path: notePath, completed: first.completed });
  assert(app.metadata.get().sessionActivity![notePath].read < app.metadata.get().sessionActivity![notePath].completed, 'An old acknowledgement cannot clear a newer notification.');
  await app.metadata.flush();
  const reloaded = new MetadataStore(app.metadata.path); await reloaded.load();
  assert.deepEqual(reloaded.get().sessionActivity, app.metadata.get().sessionActivity);

  const imageSource = await readFile(notePath, 'utf8');
  snapshot = app.agent.snapshot();
  const imagePrompt = visibleMessages(app.agent.view.transcript.messages).findLastIndex(m => m.role === 'user');
  await request('/api/rewrite', { sessionId: snapshot.state!.sessionId, revision: snapshot.history.revision, position: imagePrompt, text: 'Updated image caption.' });
  await wait(() => !app.agent.view.transcript.busy);
  const editedImages = SessionManager.open(app.agent.view.state!.sessionFile!).buildSessionContext().messages;
  assert(editedImages.some(m => m.role === 'user' && Array.isArray(m.content) && m.content.some(b => b.type === 'image') && JSON.stringify(m.content).includes('Updated image caption.')));
  assert.equal(await readFile(notePath, 'utf8'), imageSource);
  await prompt('thinking-live'); await wait(() => app.agent.view.transcript.busy);
  const steering = await prompt('Use this new direction.', { streamingBehavior: 'steer', images: [{ type: 'image', mimeType: 'image/png', data: png }], annotations: [{ quote: 'Earlier detail', comment: 'Reconsider this.', source: 'Pi reply' }] });
  assert.equal(steering.disposition, 'queued');
  assert.equal(app.agent.view.state!.pendingMessageCount, 1);
  assert.equal(app.agent.view.transcript.busy, true);
  fixture.releaseThoughts(); await wait(() => !app.agent.view.transcript.busy);
  assert.equal(app.agent.view.state!.pendingMessageCount, 0);
  assert(JSON.stringify(fixture.requests.at(-1)).includes('Reconsider this.'));
  assert(JSON.stringify(fixture.requests.at(-1)).includes('data:image/'));
  assert(JSON.stringify(SessionManager.open(app.agent.view.state!.sessionFile!).buildSessionContext().messages).includes('Use this new direction.'));
  snapshot = app.agent.snapshot();
  await request('/api/rewrite', { sessionId: snapshot.state!.sessionId, revision: 'stale', position: 0, text: 'stale' }, 409);
  await prompt('slow'); await wait(() => app.agent.view.transcript.busy);
  await request('/api/rewrite', { sessionId: snapshot.state!.sessionId, revision: snapshot.history.revision, position: 0, text: 'busy' }, 409);
  await request('/api/command', { sessionId: app.agent.view.state!.sessionId, command: { type: 'abort' } });
});
