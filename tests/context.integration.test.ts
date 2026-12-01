import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('Codex conversations retain Canvas-owned inferred context and bookmarks metadata', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const opened = await app.agent.open({ cwd: fixture.cwd });
  const id = opened.state!.sessionId;
  await app.agent.command(id, { type: 'prompt', message: 'Focus only on tests. Do not edit any files. Assume fixtures are local.' });
  for (let i = 0; i < 100 && app.agent.view.transcript.busy; i++) await new Promise(done => setTimeout(done, 10));
  const path = app.agent.view.state!.sessionFile!;
  const contexts = app.metadata.get().sessionContexts[path];
  assert.deepEqual(contexts.map(item => item.kind).sort(), ['assumption', 'focus', 'guardrail']);
  const next = await app.sessions.metadata.update(value => ({ ...value, sessionBookmarks: { ...value.sessionBookmarks, [path]: [{ id: 'bookmark', source: 'message:user:1', kind: 'code', label: 'Example', updated: 1 }] } }));
  assert.equal(next.sessionBookmarks[path][0].label, 'Example');
});
