import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { messageText, visibleMessages } from '../shared.ts';
import { createFixture } from './fixture.ts';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitUntil(check: () => boolean) {
  const until = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > until) assert.fail('Fixture never reached the expected state.');
    await delay(10);
  }
}
async function setup(t: TestContext) {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const agent = app.agent;
  const key = (await agent.open({ cwd: fixture.cwd })).state!.sessionId;
  const thread = agent.activeNativeThreadId(key)!;
  await agent.command(key, { type: 'prompt', message: 'thinking-live' });
  const turn = fixture.codex.startTerminal(thread, '91234');
  return {
    agent, fixture, key, thread, turn,
    callbacks: () => fixture.requests.filter(request => request.method === 'thread/queue/add' &&
      String((request.params as { clientUserMessageId?: string }).clientUserMessageId).startsWith('canvas-background-exit:')),
  };
}

test('exit callback waits for real queued work, deduplicates, and never becomes user text or steering', async t => {
  const { agent, fixture, key, thread, turn, callbacks } = await setup(t);
  const registered = await fixture.codex.registerTerminal(thread, turn, 91234);
  assert.equal((registered as { success: boolean }).success, true);
  assert(fixture.requests.some(request => request.method === 'thread/start' &&
    (request.params as { dynamicTools?: { name: string }[] }).dynamicTools?.some(tool => tool.name === 'notify_agent_on_exit')));
  await agent.command(key, { type: 'prompt', message: 'real queued first', streamingBehavior: 'followUp' });
  fixture.codex.finishTerminal('91234', true);
  await delay(20);
  assert.equal(callbacks().length, 0, 'a busy turn and a genuine queue are never interrupted');
  fixture.releaseThoughts();
  const messages = () => visibleMessages(agent.view.transcript.messages);
  await waitUntil(() => messages().some(message => message.role === 'assistant' && messageText(message).includes('Canvas background command completion')));
  assert.equal(callbacks().length, 1);
  assert(!fixture.requests.some(request => request.method === 'turn/steer'));
  assert(!messages().some(message => message.role === 'user' && messageText(message).includes('Canvas background command completion')));
  const human = messages().findIndex(message => message.role === 'assistant' && messageText(message).includes('Fixture reply: real queued first'));
  const automatic = messages().findIndex(message => message.role === 'assistant' && messageText(message).includes('Canvas background command completion'));
  assert(human !== -1 && automatic > human);
  assert.equal(agent.view.state?.pendingMessageCount, 0);
});

test('switching away does not lose a registered exit or redirect it to the open chat', async t => {
  const { agent, fixture, key, thread, turn, callbacks } = await setup(t);
  assert.equal((await fixture.codex.registerTerminal(thread, turn, '91234') as { success: boolean }).success, true);
  fixture.releaseThoughts();
  await waitUntil(() => !agent.view.transcript.busy);
  assert.deepEqual(agent.snapshot().wakePendingSessions?.map(({ sessionId, commands }) => [sessionId, commands.map(({ command }) => command)]), [[key, ['fixture command']]]);
  assert(!agent.idleForUpdate());
  const other = (await agent.open({ cwd: fixture.otherCwd })).state!.sessionId;
  assert.deepEqual(agent.snapshot().wakePendingSessions?.map(({ sessionId, commands }) => [sessionId, commands.map(({ command }) => command)]), [[key, ['fixture command']]]);
  fixture.codex.finishTerminal('91234');
  await waitUntil(() => callbacks().length === 1);
  await waitUntil(() => agent.snapshot().wakePendingSessions?.length === 0);
  assert.equal((callbacks()[0].params as { threadId: string }).threadId, thread);
  assert.equal(agent.view.state?.sessionId, other);
  assert.notEqual(key, other);
  assert.equal(agent.view.transcript.messages.length, 0);
});

test('Stop cancels callbacks; unregistered and wrong-thread commands cannot wake an agent', async t => {
  const { agent, fixture, key, thread, turn, callbacks } = await setup(t);
  assert.equal((await fixture.codex.registerTerminal('foreign-thread', turn, '91234') as { success: boolean }).success, false);
  assert.equal((await fixture.codex.registerTerminal(thread, turn, '99999') as { success: boolean }).success, false);
  fixture.codex.startTerminal(thread, '12345');
  fixture.codex.finishTerminal('12345');
  assert.equal((await fixture.codex.registerTerminal(thread, turn, '91234') as { success: boolean }).success, true);
  await agent.command(key, { type: 'abort' });
  fixture.codex.finishTerminal('91234');
  await waitUntil(() => !agent.view.transcript.busy);
  await delay(40);
  assert.equal(callbacks().length, 0);
});

test('an exit observed just before registration is not lost', async t => {
  const { agent, fixture, thread, turn, callbacks } = await setup(t);
  fixture.codex.finishTerminal('91234');
  assert.equal((await fixture.codex.registerTerminal(thread, turn, '91234') as { success: boolean }).success, true);
  fixture.releaseThoughts();
  await waitUntil(() => callbacks().length === 1);
  await waitUntil(() => !agent.view.transcript.busy);
});
