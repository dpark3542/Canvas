import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reasoningSummaryRows } from '../src/reasoning.ts';

test('preserves plain summaries and uses an actual title only when it heads a native part', () => {
  assert.deepEqual(reasoningSummaryRows('', [
    '**Checking layout**\n\nSummary body.',
    'Working on the source.\n\n**Emphasis in body** is not a separate thought.',
    '## Validating tests\nMore detail',
  ]), ['Checking layout', 'Working on the source.', 'Validating tests']);
  assert.deepEqual(reasoningSummaryRows('Plain summary'), ['Plain summary']);
  assert.deepEqual(reasoningSummaryRows('', [' ', '', '**Inspecting']), []);
  assert.deepEqual(reasoningSummaryRows('Reading files\nRunning tests'), ['Reading files', 'Running tests']);
  assert.deepEqual(reasoningSummaryRows('**Inspecting** and explaining unnecessary details'), ['Inspecting']);
  assert.deepEqual(reasoningSummaryRows('<!-- no public update -->\nPreparing response'), ['Preparing response']);
  assert.deepEqual(reasoningSummaryRows('', []), []);
});

import { join } from 'node:path';
import { createFixture } from './fixture.ts';
import { createCanvasServer } from '../server/index.ts';
import type { ThinkingBlock } from '../shared.ts';

test('native reasoning parts survive streaming, completion and reopening, including unformatted summaries', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const { sessionId } = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(sessionId, { type: 'prompt', message: 'mixed-reasoning-summary' });
  const blocks = () => app.agent.snapshot().transcript.messages.flatMap(m => m.role === 'assistant' ? m.content : []).filter((b): b is ThinkingBlock => b.type === 'thinking' && b.source === 'reasoning');
  const rows = () => blocks().flatMap(b => reasoningSummaryRows(b.thinking, b.summaryParts));
  const deadline = Date.now() + 5000;
  while (rows().length !== 2 || rows().at(-1) !== 'Checking the test results.') {
    assert(Date.now() < deadline, 'Native summary parts never reached the transcript.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert(app.agent.snapshot().transcript.busy);
  assert.deepEqual(rows(), ['Reading files', 'Checking the test results.']);
  assert(!JSON.stringify(blocks()).includes('unrelated private reasoning'));
  assert.equal((fixture.requests.find(r => r.method === 'turn/start')?.params as { summary?: string }).summary, 'auto');
  const start = fixture.requests.find(r => r.method === 'thread/start')?.params as { config: Record<string, unknown> };
  assert.equal(start.config['features.concurrent_reasoning_summaries'], false);
  fixture.releaseThoughts();
  await app.agent.open({ cwd: fixture.otherCwd });
  await app.agent.open({ path: sessionId });
  assert.deepEqual(rows(), ['Reading files', 'Checking the test results.']);
  assert(!JSON.stringify(blocks()).includes('unrelated private reasoning'));
});
