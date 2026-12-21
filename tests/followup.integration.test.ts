import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createCanvasServer } from '../server/index.ts';
import { messageText, visibleMessages } from '../shared.ts';
import { createFixture } from './fixture.ts';

test('a native Codex follow-up starts after the current turn and remains streamed in the same conversation', { timeout: 30_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const wait = async (predicate: () => boolean) => {
    const end = Date.now() + 10_000;
    while (!predicate()) {
      if (Date.now() > end) assert.fail('operation did not settle');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };

  let startFollowUp: (() => void) | undefined;
  fixture.codex.queueHandoff = start => { startFollowUp = start; };
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'thinking-live' });
  const messages = () => visibleMessages(app.agent.view.transcript.messages);
  await wait(() => messages().some(message => message.role === 'assistant' && messageText(message).includes('streaming')));
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'after the first turn', streamingBehavior: 'followUp' });
  await wait(() => app.agent.view.state?.pendingMessageCount === 1);

  // The turn is already known via turn/start. A late/duplicate start event
  // for that same turn is not the queued submission starting.
  fixture.codex.repeatActiveTurnStarted();
  fixture.releaseThoughts();
  await wait(() => app.agent.view.state?.pendingMessageCount === 0);
  await setImmediate(); // Flush the server's completed-turn/queue updates.
  assert(app.agent.view.transcript.busy, 'Canvas showed idle during the native queue handoff');
  assert(startFollowUp);
  assert(!messages().some(message => message.role === 'user' && messageText(message) === 'after the first turn'));
  startFollowUp();
  const followUpReply = () => messages().find(message => message.role === 'assistant' && messageText(message) === 'Fixture reply: after the first turn');
  await wait(() => !!followUpReply() && !app.agent.view.transcript.busy);
  assert(fixture.codex.requests.some(request => request.method === 'thread/queue/add'));
  assert(!fixture.codex.requests.some(request => request.method === 'thread/queue/start'));
  assert.equal(app.agent.view.state?.pendingMessageCount, 0);
  assert.equal(messages().filter(message => message.role === 'user' && messageText(message) === 'after the first turn').length, 1);
});

test('stopping clears a pending native follow-up before it can continue', { timeout: 30_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const wait = async (predicate: () => boolean) => {
    const end = Date.now() + 10_000;
    while (!predicate()) {
      if (Date.now() > end) assert.fail('operation did not settle');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };

  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'thinking-live' });
  await wait(() => app.agent.view.transcript.busy);
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'must not continue', streamingBehavior: 'followUp' });
  await wait(() => app.agent.view.state?.pendingMessageCount === 1);
  await app.agent.command(state.sessionId, { type: 'abort' });
  await wait(() => !app.agent.view.transcript.busy);
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.equal(app.agent.view.state?.pendingMessageCount, 0);
  assert(fixture.codex.requests.some(request => request.method === 'thread/queue/delete'));
  assert(!visibleMessages(app.agent.view.transcript.messages).some(message => message.role === 'user' && messageText(message).includes('must not continue')));
});
