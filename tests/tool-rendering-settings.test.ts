import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createCanvasServer } from '../server/index.ts';
import { MetadataStore } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';
import type { ToolRenderingRule } from '../tool-rendering.ts';

test('file rules are read-only in Canvas, retain legacy rules, and cannot replace existing renderers', async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const dataDir = join(fixture.root, 'ui'), path = join(dataDir, 'ui.json'), rulesDir = join(dataDir, 'tool-rendering');
  const legacy: ToolRenderingRule = { id: 'old-make', match: 'shell', target: 'make', icon: 'tool' };
  const npm: ToolRenderingRule = { id: 'npm', match: 'shell', target: 'npm', icon: '💡', headline: 'Running {command}' };
  await mkdir(rulesDir, { recursive: true });
  const initial = new MetadataStore(path);
  await initial.update(value => ({ ...value, toolRenderingRules: [legacy] }));
  for (const [name, rule] of [
    ['npm', npm],
    ['legacy-conflict', { ...legacy, id: 'different', target: 'MAKE.exe' }],
    ['built-in-conflict', { ...npm, id: 'cat', target: 'Cat.exe' }],
    ['rust-conflict', { ...npm, id: 'cargo', target: 'cargo.exe' }],
    ['cpp-conflict', { ...npm, id: 'clangpp', target: 'clang++.exe' }],
    ['dupe-a', { ...npm, id: 'a', target: 'curl' }],
    ['dupe-b', { ...npm, id: 'b', target: 'Curl.exe' }],
  ] as const) await writeFile(join(rulesDir, name + '.json'), JSON.stringify(rule));
  await writeFile(join(rulesDir, 'malformed.json'), 'not JSON');
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  try {
    assert.deepEqual(app.metadata.get().toolRenderingRules?.map(rule => rule.id), ['old-make', 'npm']);
    const headers = { 'X-Canvas-Request': '1', Origin: app.url, 'Content-Type': 'application/json' };
    const connected = await fetch(app.url + '/api/connect', { method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + app.token } });
    const auth = { ...headers, Cookie: connected.headers.get('set-cookie')!.split(';')[0] };
    for (const operation of [{ type: 'save', rule: { ...npm, headline: 'Changed' } }, { type: 'remove', id: legacy.id }]) {
      const response = await fetch(app.url + '/api/tool-rendering', { method: 'POST', headers: auth, body: JSON.stringify({ operation }) });
      assert.equal(response.status, 404);
    }
    const next = await fetch(app.url + '/api/ui', {
      method: 'POST', headers: auth, body: JSON.stringify({ ...app.metadata.get(), sidebarCollapsed: true, toolRenderingRules: [] }),
    });
    assert.equal(next.status, 200);
    assert.deepEqual(app.metadata.get().toolRenderingRules?.map(rule => rule.id), ['old-make', 'npm']);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).toolRenderingRules, [legacy]);
    assert.deepEqual(JSON.parse(await readFile(join(rulesDir, 'npm.json'), 'utf8')), npm);
  } finally { await app.close(); }
});
