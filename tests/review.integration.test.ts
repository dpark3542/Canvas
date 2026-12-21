import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createCanvasServer } from '../server/index.ts';
import { reviewResults } from '../server/review.ts';
import { MetadataStore } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';

async function wait(predicate: () => boolean) {
  for (let i = 0; i < 400; i++) { if (predicate()) return; await delay(10); }
  assert.fail('Timed out waiting for review state');
}
const targets = (data: Record<string, unknown>) => data.visibleReplyTargets as { itemId: string; text: string }[];

test('rejects ambiguous quotes and any unknown target ID', () => {
  assert.deepEqual(reviewResults({ annotations: [
    { itemId: 'missing', quote: 'once', comment: 'wrong target' },
    { itemId: 'known', quote: 'repeat', comment: 'ambiguous' },
    { itemId: 'known', quote: 'once', comment: ' valid ' },
    { itemId: 'known', quote: 'once', comment: 'duplicate' },
  ] }, new Map([['known','repeat repeat once']])), [
    { itemId: 'known', quote: 'once', comment: 'valid' },
  ]);
});

test('existing reviewer model settings migrate without losing annotations or enabling Review elsewhere', async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const metadata = new MetadataStore(join(fixture.root, 'ui.json'));
  const annotations = [{ itemId: 'reply', quote: 'claim', comment: 'correction' }];
  await writeFile(metadata.path, JSON.stringify({ ...metadata.get(), sessionReviews: {
    legacy: { model: { id: 'former-reviewer', provider: 'openai' }, annotations },
    disabled: { annotations },
    noThinking: { thinkingLevel: 'off', annotations },
  } }));
  await metadata.load();
  assert.deepEqual(metadata.get().sessionReviews, {
    legacy: { thinkingLevel: 'high', annotations },
    disabled: { annotations },
    noThinking: { thinkingLevel: 'off', annotations },
  });
});

test('a stale review is discarded but interrupted text stays eligible with the newer user context', { timeout: 15_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  let resolveOld!: () => void;
  const gate = new Promise<void>(resolve => { resolveOld = resolve; });
  t.after(async () => { resolveOld(); await app.close(); await fixture.close(); });
  const sessionId = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.setReviewThinkingLevel(sessionId, 'high');
  const reviewed: Record<string, unknown>[] = [];
  fixture.codex.backgroundTransform = async data => {
    reviewed.push(data);
    const old = targets(data).find(item => item.text.includes('streaming'));
    if (reviewed.length === 1) {
      await gate;
      return { annotations: [{ itemId: old!.itemId, quote: 'streaming', comment: 'Obsolete correction.' }] };
    }
    const evidence = JSON.stringify(data.transcript);
    if (evidence.includes('I already corrected')) return { annotations: [] };
    return { annotations: targets(data).filter(item => item.text.includes('new wrong claim')).map(item =>
      ({ itemId: item.itemId, quote: 'new wrong claim', comment: 'Only the reviewer should say this.' })) };
  };

  await app.agent.command(sessionId, { type: 'prompt', message: 'thinking-live' });
  await wait(() => app.agent.view.transcript.messages.some(message => message.role === 'assistant' &&
    message.content.some(item => item.type === 'text' && item.text.includes('streaming'))));
  const original = app.agent.activeNativeThreadId(sessionId)!;
  fixture.codex.startTerminal(original, 'review-fixture-command', 'fixture evidence read');
  fixture.codex.finishTerminal('review-fixture-command');
  await app.agent.command(sessionId, { type: 'abort' });
  await wait(() => reviewed.length === 1);
  assert.match(JSON.stringify(reviewed[0].transcript), /fixture command finished/);

  await app.agent.command(sessionId, { type: 'prompt', message: 'I already corrected the first claim.' });
  resolveOld();
  await wait(() => reviewed.length === 2);
  assert(targets(reviewed[1]).some(item => item.text.includes('streaming')));
  assert.match(JSON.stringify(reviewed[1].transcript), /I already corrected the first claim/);
  assert.deepEqual(app.metadata.get().sessionReviews?.[sessionId].annotations, []);

  await app.agent.setReviewThinkingLevel(sessionId, null);
  await app.agent.command(sessionId, { type: 'prompt', message: 'A turn with Review off.' });
  await wait(() => !app.agent.view.transcript.busy);
  assert.equal(reviewed.length, 2);
  await app.agent.setReviewThinkingLevel(sessionId, 'high');
  fixture.codex.backgroundTransform = data => {
    reviewed.push(data);
    return { annotations: targets(data).filter(item => item.text.includes('new wrong claim')).map(item =>
      ({ itemId: item.itemId, quote: 'new wrong claim', comment: 'Only the reviewer should say this.' })) };
  };
  await app.agent.command(sessionId, { type: 'prompt', message: 'A new wrong claim.' });
  await wait(() => app.metadata.get().sessionReviews?.[sessionId].annotations.length === 1);
  assert.match(JSON.stringify(reviewed.at(-1)?.transcript), /A turn with Review off/);
  assert.equal(targets(reviewed.at(-1)!).length, 1);
  const background = fixture.codex.backgroundRequests.filter(request => request.method === 'thread/start');
  assert(background.length > 0 && background.every(request => {
    const params = request.params as Record<string, unknown>;
    return params.ephemeral === true && Array.isArray(params.environments) && params.environments.length === 0 &&
      Array.isArray(params.dynamicTools) && params.dynamicTools.length === 0 && params.sandbox === 'read-only';
  }));
  assert(!JSON.stringify(fixture.requests).includes('Only the reviewer should say this.'));
  assert(!JSON.stringify(app.agent.view.transcript).includes('Only the reviewer should say this.'));
});

test('steering retains both assistant segments and gives the reviewer the steer', { timeout: 12_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const sessionId = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  let captured: Record<string, unknown> | undefined;
  fixture.codex.backgroundTransform = data => { captured = data; return { annotations: [] }; };
  await app.agent.setReviewThinkingLevel(sessionId, 'high');
  await app.agent.command(sessionId, { type: 'prompt', message: 'thinking-live' });
  await wait(() => app.agent.view.transcript.messages.some(message => message.role === 'assistant' &&
    message.content.some(item => item.type === 'text' && item.text.includes('streaming'))));
  await app.agent.command(sessionId, { type: 'prompt', streamingBehavior: 'steer', message: 'steer to a separate reply' });
  fixture.releaseThoughts();
  await wait(() => !!captured);
  assert(targets(captured!).some(item => item.text.includes('streaming')));
  assert(targets(captured!).some(item => item.text.includes('Reply to the steering message')));
  assert.match(JSON.stringify(captured!.transcript), /steer to a separate reply/);
});

test('reviews use the actual reply model with independent effort, even during a staged model switch', { timeout: 15_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const sessionId = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(sessionId, { type: 'set_thinking_level', level: 'low' });
  await app.agent.setReviewThinkingLevel(sessionId, 'high');
  fixture.codex.backgroundTransform = () => ({ annotations: [] });
  const reviewTurns = () => fixture.codex.backgroundRequests.filter(request => request.method === 'turn/start').map(request =>
    request.params as { model: string; effort: string });
  await app.agent.command(sessionId, { type: 'prompt', message: 'thinking-live' });
  await wait(() => app.agent.view.transcript.messages.some(message => message.role === 'assistant' &&
    message.content.some(item => item.type === 'text' && item.text.includes('streaming'))));
  await app.agent.command(sessionId, { type: 'set_model', modelId: 'fixture-text', provider: 'openai' });
  await assert.rejects(app.agent.setReviewThinkingLevel(sessionId, 'high'), /supported by the conversation model/);
  fixture.releaseThoughts();
  await wait(() => reviewTurns().length === 1);
  assert.equal(reviewTurns()[0].model, 'fixture');
  assert.equal(reviewTurns()[0].effort, 'high');
  await wait(() => !app.agent.view.transcript.busy);
  await app.agent.command(sessionId, { type: 'prompt', message: 'Use the staged model now.' });
  await wait(() => reviewTurns().length === 2);
  assert.equal(reviewTurns()[1].model, 'fixture-text');
  assert.equal(reviewTurns()[1].effort, 'medium');
  assert.equal(app.agent.view.state?.thinkingLevel, 'low');
  assert.equal(app.metadata.get().sessionReviews?.[sessionId].thinkingLevel, 'high');
  await app.agent.command(sessionId, { type: 'set_model', modelId: 'fixture', provider: 'openai' });
  await app.agent.command(sessionId, { type: 'prompt', message: 'Switch back to the original model.' });
  await wait(() => reviewTurns().length === 3);
  assert.equal(reviewTurns()[2].model, 'fixture');
  assert.equal(reviewTurns()[2].effort, 'high');
});
