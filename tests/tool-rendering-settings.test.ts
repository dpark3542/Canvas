import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { MetadataStore } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';
import type { ToolRenderingRule } from '../tool-rendering.ts';

test('tool rendering edits persist, merge independently and reject invalid or unauthenticated rules', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const header = { 'X-Canvas-Request': '1', Origin: app.url, 'Content-Type': 'application/json' };
  const send = (operation: object, cookie?: string) => fetch(app.url + '/api/tool-rendering', {
    method: 'POST', headers: { ...header, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({ operation }),
  });
  const jq: ToolRenderingRule = { id: 'jq', match: 'shell', target: 'jq', icon: '💡', output: 'json', headline: 'Query {command}' };
  const rg: ToolRenderingRule = { id: 'rg', match: 'shell', target: 'rg', icon: 'search', output: 'search-results' };
  assert.equal((await send({ type: 'save', rule: jq })).status, 401);
  const connected = await fetch(app.url + '/api/connect', { method: 'POST', headers: { ...header, Authorization: 'Bearer ' + app.token } });
  const cookie = connected.headers.get('set-cookie')!.split(';')[0];
  assert.deepEqual((await Promise.all([jq, rg].map(rule => send({ type: 'save', rule }, cookie)))).map(r => r.status), [200, 200]);
  assert.equal((await send({ type: 'save', rule: { ...jq, id: 'invalid', headline: '{arbitraryExpression}' } }, cookie)).status, 400);
  assert.equal((await send({ type: 'save', rule: { ...jq, id: 'duplicate', target: 'JQ.exe' } }, cookie)).status, 400);
  const disk = new MetadataStore(app.metadata.path);
  await disk.load();
  assert.deepEqual(disk.get().toolRenderingRules?.map(r => r.id).sort(), ['jq', 'rg']);
  assert.equal((await send({ type: 'remove', id: 'jq' }, cookie)).status, 200);
  await disk.load();
  assert.deepEqual(disk.get().toolRenderingRules?.map(r => r.id), ['rg']);
});
