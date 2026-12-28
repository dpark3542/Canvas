import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, writeFile, symlink } from 'node:fs/promises';
import { createCanvasServer } from '../server/index.ts';
import { MetadataStore } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';

test('script registrations are read-only, ignore legacy rules, and override built-ins', async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const dataDir = join(fixture.root, 'ui'), path = join(dataDir, 'ui.json'), rulesDir = join(dataDir, 'tool-rendering');
  const legacy = { id: 'old-make', match: 'shell', target: 'make', icon: 'tool' };
  const npm = { id: 'npm', match: 'shell', target: 'npm', script:'custom.star' };
  await mkdir(rulesDir, { recursive: true });
  const initial = new MetadataStore(path);
  await initial.update(value => value);
  await writeFile(path,JSON.stringify({...initial.get(),toolRenderingRules:[legacy]}));
  await writeFile(join(rulesDir,'custom.star'),"def render(ctx):\n  return {\"headline\":\"Custom\"}");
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
  await writeFile(join(dataDir,'outside.star'),'def render(ctx):\n  return {}');
  if(process.platform!=='win32') {
    await symlink(join(dataDir,'outside.star'),join(rulesDir,'linked.star'));
    await writeFile(join(rulesDir,'linked.json'),JSON.stringify({...npm,id:'linked',target:'linked',script:'linked.star'}));
  }
  await writeFile(join(rulesDir,'large.star'),'#'.repeat(65537));
  await writeFile(join(rulesDir,'large.json'),JSON.stringify({...npm,id:'large',target:'large',script:'large.star'}));
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  try {
    assert.deepEqual(app.metadata.get().toolRenderingRules?.filter(rule=>!rule.builtin).map(rule => rule.id), ['cat','clangpp','npm','cargo']);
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
    assert.deepEqual(app.metadata.get().toolRenderingRules?.filter(rule=>!rule.builtin).map(rule => rule.id), ['cat','clangpp','npm','cargo']);
    assert.equal(JSON.parse(await readFile(path, 'utf8')).toolRenderingRules, undefined);
    assert.deepEqual(JSON.parse(await readFile(join(rulesDir, 'npm.json'), 'utf8')), npm);
  } finally { await app.close(); }
});
