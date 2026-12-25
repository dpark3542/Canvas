import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { MetadataStore } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';

test('legacy Context preferences and entries cannot reactivate the removed feature', async t => {
  const fixture = await createFixture();
  const chat = fixture.codex.seedHistory(fixture.cwd, 1);
  const dataDir = join(fixture.root, 'ui');
  const metadata = new MetadataStore(join(dataDir, 'ui.json'));
  const bookmark = { id: 'bookmark', source: 'message:user:1', kind: 'code' as const, label: 'Example', updated: 1 };
  await metadata.update(value => ({ ...value, sessionBookmarks: { [chat.path]: [bookmark] }, notePolishEnabled: false }));
  const legacy = { contextEnabled: true, sessionContexts: { [chat.path]: [{ id: 'retired', kind: 'guardrail', text: 'Do not use this obsolete rule.' }] } };
  await writeFile(metadata.path, JSON.stringify({ ...metadata.get(), ...legacy }));
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  assert(!('contextEnabled' in app.metadata.get()));
  assert(!('sessionContexts' in app.metadata.get()));
  assert.deepEqual(app.metadata.get().sessionBookmarks[chat.path], [bookmark]);
  const post = (path: string, input: object, headers: Record<string, string>) => fetch(app.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1', Origin: app.url, ...headers }, body: JSON.stringify(input)
  });
  const connected = await post('/api/connect', {}, { Authorization: 'Bearer ' + app.token });
  const headers = { Cookie: connected.headers.get('set-cookie')!.split(';', 1)[0] };
  // A stale browser tab cannot reenable/inject Context even with valid auth.
  assert.equal((await post('/api/context', { path: chat.path, contexts: [] }, headers)).status, 404);
  assert.equal((await post('/api/ui', { ...app.metadata.get(), ...legacy }, headers)).status, 200);
  assert(!('contextEnabled' in app.metadata.get()));
  assert(!('sessionContexts' in app.metadata.get()));
  const { sessionId } = (await app.agent.open({ path: chat.path })).state!;
  await app.agent.command(sessionId, { type: 'prompt', message: 'Do not edit any files. Assume fixtures are local.' });
  const deadline = Date.now() + 4000;
  while (app.agent.view.transcript.busy) {
    assert(Date.now() < deadline);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(fixture.codex.backgroundRequests, []);
  assert.deepEqual(fixture.codex.otherInjections, []);
  assert.equal(fixture.requests.filter(request => request.method === 'turn/start').length, 1);
  const onDisk = JSON.parse(await readFile(metadata.path, 'utf8'));
  assert(!('contextEnabled' in onDisk));
  assert(!('sessionContexts' in onDisk));
  assert.deepEqual(onDisk.sessionBookmarks[chat.path], [bookmark]);
});
