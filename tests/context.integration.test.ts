import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { MetadataStore } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';

test('accepted native prompts infer context; authenticated metadata endpoints persist bookmark toggles', async t => {
  const fixture = await createFixture();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), customTools: fixture.customTools });
  t.after(async () => { await app.close(); await fixture.close(); if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
  const origin = app.url;
  const connect = await fetch(origin + '/api/connect', { method: 'POST', headers: { Origin: origin, 'X-Canvas-Request': '1', Authorization: `Bearer ${app.token}` } });
  const cookie = connect.headers.get('set-cookie')!.split(';')[0];
  const request = async <T>(path: string, input: unknown): Promise<T> => {
    const response = await fetch(origin + path, { method: 'POST', headers: { Cookie: cookie, Origin: origin, 'X-Canvas-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const value = await response.json(); assert.equal(response.status, 200, JSON.stringify(value)); return value;
  };
  const created = await request<{ state: { sessionId: string } }>('/api/new', { cwd: fixture.cwd });
  await request('/api/command', { sessionId: created.state.sessionId, command: { type: 'prompt', message: 'Focus only on the browser UI. Do not edit any files. Assume tests are local.' } });
  for (let i = 0; i < 100 && app.agent.view.transcript.busy; i++) await new Promise(done => setTimeout(done, 10));
  const path = app.agent.view.state!.sessionFile!;
  assert.deepEqual(app.metadata.get().sessionContexts[path]?.map(item => item.text), [
    'Focus only on the browser UI.', 'Do not edit any files.', 'Assume tests are local.',
  ]);
  const bookmark = { id: 'message:assistant:1|bookmark:code:0', source: 'message:assistant:1|assistant:0', kind: 'code' as const, label: 'TypeScript', updated: Date.now() };
  await request('/api/bookmarks', { path, bookmarks: [bookmark] });
  assert.deepEqual(app.metadata.get().sessionBookmarks[path], [bookmark]);
  await request('/api/context', { path, contexts: [] });
  assert.deepEqual(app.metadata.get().sessionContexts[path], []);
  await app.metadata.flush();
  const reloaded = new MetadataStore(app.metadata.path); await reloaded.load();
  assert.deepEqual(reloaded.get().sessionBookmarks[path], [bookmark]);
});
