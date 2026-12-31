import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { extractOutputs, OutputStore } from '../server/outputs.ts';

test('index contains only real Markdown outputs, not code contents or unsafe media', () => {
  const source = '![Good][image]\n\n[image]: ./plot.png\n\n```python\n![not an image](x.png)\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n![No](http://example.org/a.png)\n\n![Video](./clip.mp4)';
  const outputs = extractOutputs('one', source);
  assert.deepEqual(outputs.map(x => x.kind), ['image', 'code', 'table', 'video']);
  assert.match(outputs[0].source, /plot\.png/);
  assert.equal(extractOutputs('one', source, 'commentary').length, 2);
});

test('persistent index orders and deduplicates new outputs and treats corruption as empty', async () => {
  await mkdir(resolve('.cache'), { recursive: true });
  const dir = await mkdtemp(resolve('.cache/outputs-'));
  try {
    const store = new OutputStore(dir);
    assert.deepEqual(await store.list('one'), []);
    const first = extractOutputs('a', '```js\nfirst()\n```');
    const second = extractOutputs('b', '```js\nsecond()\n```\n\n```js\nthird()\n```');
    await Promise.all([store.add('one', first), store.add('one', second), store.add('one', first)]);
    const reopened = new OutputStore(dir);
    assert.deepEqual((await reopened.list('one')).map(x => x.label), ['third()', 'second()', 'first()']);
    assert.equal((await reopened.get('one', first[0].id))?.source, first[0].source);
    assert.deepEqual(await reopened.list('two'), []);
    await writeFile(join(dir, (await readdir(dir))[0]), '{broken');
    assert.deepEqual(await reopened.list('one'), []);
    await reopened.add('one', second);
    assert.deepEqual((await reopened.list('one')).map(x => x.label), ['third()', 'second()']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('background assistant completion is persisted and API is authenticated and session-scoped across server restart', async () => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'ui');
  let app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  try {
    const legacy = fixture.codex.seedConversation(fixture.cwd, 'Old input', '```js\nlegacy()\n```');
    await app.agent.open({ path: legacy.path });
    assert.deepEqual(await app.agent.outputs.list(legacy.path), []);
    await app.agent.command(legacy.path, { type: 'prompt', message: 'thinking-live' });
    // Existing fixture exposes a held native agent item. Switch away before completion.
    await app.agent.open({ cwd: fixture.otherCwd });
    const other = app.agent.view.state!.sessionId;
    fixture.codex.addProgressProse('```js\nbackgroundOutput()\n```');
    fixture.releaseThoughts();
    assert.deepEqual((await app.agent.outputs.list(legacy.path)).map(output => output.label), ['backgroundOutput()']);
    assert.deepEqual(await app.agent.outputs.list(other), []);
    await app.close();
    app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
    await app.agent.open({ path: legacy.path });
    const url = app.url + '/api/outputs?' + new URLSearchParams({ session: legacy.path });
    assert.equal((await fetch(url)).status, 401);
    const connect = await fetch(app.url + '/api/connect', { method: 'POST', headers: { Origin: app.url, Authorization: `Bearer ${app.token}`, 'X-Canvas-Request': '1' } });
    assert.equal(connect.status, 200);
    const headers = { Cookie: connect.headers.get('set-cookie')!.split(';')[0] };
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    const summaries = await response.json() as { id: string; label: string; source?: string }[];
    assert.deepEqual(summaries.map(output => output.label), ['backgroundOutput()']);
    assert.equal(summaries[0].source, undefined);
    const selected = await fetch(url + '&id=' + summaries[0].id, { headers });
    assert.match((await selected.json() as { source: string }).source, /backgroundOutput/);
    assert.equal((await fetch(app.url + '/api/outputs?' + new URLSearchParams({ session: other }), { headers })).status, 404);
    await app.agent.open({ path: other });
    assert.equal((await fetch(url, { headers })).status, 404);
  } finally { await app.close(); await fixture.close(); }
});

test('server shutdown waits for pending output writes', async () => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'ui');
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  try {
    const output = extractOutputs('last-item', '```js\nlastOutput()\n```');
    let written = false;
    const pending = app.agent.outputs.add('session', output).then(result => { written = true; return result; });
    await app.close();
    assert.equal(written, true);
    assert.equal(await pending, true);
    const reopened = new OutputStore(join(dataDir, 'outputs'));
    assert.deepEqual((await reopened.list('session')).map(item => item.label), ['lastOutput()']);
  } finally { await fixture.close(); }
});
