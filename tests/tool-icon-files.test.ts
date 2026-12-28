import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, testPng } from './fixture.ts';
import { validateToolScriptRegistrations } from '../tool-scripts.ts';

const rule = (id: string, icon: string) => ({ id, icons:{logo:icon}, script:'icon.star', match: 'shell', target: id });
test('configured icon file paths are accepted in addition to named and emoji icons, not URLs', () => {
  for (const icon of ['icons/a.svg', '/tmp/my icon.png', '~/icon.webp', 'C:\\Users\\Davin\\icon.ico']) {
    assert.equal(validateToolScriptRegistrations([rule('example', icon)])[0].icons?.logo, icon);
  }
  for (const icon of ['https://example.com/x.png', 'data:image/svg+xml,x.svg', 'file:///tmp/x.png', '//host/path.png', 'x.exe', 'x.txt', 'x.png\0']) {
    assert.throws(() => validateToolScriptRegistrations([rule('example', icon)]), /Invalid icon assets/, icon);
  }
});
test('only configured local icon assets are served to authenticated Canvas clients', async t => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'app-data');
  const directory = join(dataDir, 'tool-rendering');
  const absolute = join(fixture.otherCwd, 'icon.png');
  await mkdir(directory, { recursive: true });
  await writeFile(absolute, testPng);
  await writeFile(join(directory,'icon.star'),"def render(ctx):\n  return {\"icon\":\"asset:logo\"}");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="green"/></svg>';
  await writeFile(join(directory, 'my icon.svg'), svg);
  await writeFile(join(directory, 'invalid.svg'), '<html><script>alert(1)</script></html>');
  await mkdir(join(dataDir, 'icons'));
  await writeFile(join(dataDir, 'icons', 'sibling.png'), testPng);
  await mkdir(join(fixture.otherCwd, '.codex'));
  const privateImage = join(fixture.otherCwd, '.codex', 'private.png');
  await writeFile(privateImage, testPng);
  await writeFile(join(fixture.otherCwd, 'unconfigured.png'), testPng);
  for (const [id, icon] of [['relative', 'my icon.svg'], ['absolute', absolute], ['invalid', 'invalid.svg'], ['private', privateImage], ['sibling', '../icons/sibling.png'], ['absent', 'absent.png']]) {
    await writeFile(join(directory, id + '.json'), JSON.stringify(rule(id, icon)));
  }
  // Protect canonical targets as well as written path names.
  if (process.platform !== 'win32') {
    await symlink(privateImage, join(directory, 'symlink.png'));
    await writeFile(join(directory, 'symlink.json'), JSON.stringify(rule('symlink', 'symlink.png')));
  }
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const connected = await fetch(app.url + '/api/connect', { method: 'POST', headers: { Origin: app.url, 'X-Canvas-Request': '1', Authorization: `Bearer ${app.token}` } });
  const Cookie = connected.headers.get('set-cookie')!.split(';')[0];
  const image = (id: string, headers: Record<string, string> = { Cookie }, extra = '') =>
    fetch(app.url + '/api/tool-icon?id=' + encodeURIComponent(id) + '&asset=logo' + extra, { headers });
  assert.equal((await image('relative', {})).status, 401);
  assert.equal((await image('relative', { Cookie, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await fetch(app.url+'/api/tool-icon?id=relative&asset=arbitrary',{headers:{Cookie}})).status,404);
  const vector = await image('relative');
  assert.equal(vector.status, 200);
  assert.equal(vector.headers.get('Content-Type'), 'image/svg+xml');
  assert.match(vector.headers.get('Content-Security-Policy')!, /sandbox; default-src 'none'/);
  assert.equal(vector.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(vector.headers.get('Cache-Control'), 'no-store');
  assert.equal(await vector.text(), svg);
  const raster = await image('absolute', { Cookie }, '&path=' + encodeURIComponent(join(fixture.otherCwd, 'unconfigured.png')));
  assert.equal(raster.status, 200);
  assert.deepEqual(Buffer.from(await raster.arrayBuffer()), testPng);
  assert.equal((await image('sibling')).status, 200);
  for (const id of ['invalid', 'private', 'absent', 'symlink', 'unknown', join(fixture.otherCwd, 'unconfigured.png')]) {
    assert.equal((await image(id)).status, 404, id);
  }
});
