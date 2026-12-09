import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { MetadataStore } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';

test('Details width writes require authentication and cannot overwrite other preferences', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  await app.metadata.update(value => ({ ...value, notePolishEnabled: false, contextEnabled: false, sidebarWidth: 310 }));
  const origin = { Origin: app.url, 'X-Canvas-Request': '1' };
  const post = (path: string, input: Record<string, unknown>, headers: Record<string, string> = origin) => fetch(app.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input),
  });
  assert.equal((await post('/api/details-width', { width: 360 })).status, 401);
  const connection = await post('/api/connect', {}, { ...origin, Authorization: `Bearer ${app.token}` });
  assert.equal(connection.status, 200);
  const auth = { ...origin, Cookie: connection.headers.get('set-cookie')!.split(';')[0] };
  assert.equal((await post('/api/details-width', { width: 360 }, { ...auth, Origin: 'https://example.test' })).status, 403);
  for (const width of [219, 481, 333.5, '360', null]) {
    assert.equal((await post('/api/details-width', { width }, auth)).status, 400);
  }
  assert.equal(app.metadata.get().rightPaneWidth, undefined);
  const resized = await post('/api/details-width', { width: 360, contextEnabled: true, notePolishEnabled: true, sidebarWidth: 470 }, auth);
  assert.equal(resized.status, 200);
  assert.deepEqual(await resized.json(), { width: 360 });
  assert.equal(app.metadata.get().contextEnabled, false);
  assert.equal(app.metadata.get().notePolishEnabled, false);
  assert.equal(app.metadata.get().sidebarWidth, 310);
  assert.equal((await post('/api/ui', { ...app.metadata.get(), rightPaneWidth: 290, sidebarCollapsed: true }, auth)).status, 200);
  const loaded = new MetadataStore(app.metadata.path);
  await loaded.load();
  assert.equal(loaded.get().sidebarCollapsed, true);
  assert.equal(loaded.get().rightPaneWidth, 360);
});
