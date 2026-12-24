import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, testPng } from './fixture.ts';

test('chat images are authenticated, load readable images independent of directory, name, and size', async t => {
  const fixture = await createFixture();
  const privateDir = join(fixture.cwd, 'app-data');
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: privateDir, homeDirectory: fixture.otherCwd, codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  const connected = await fetch(app.url + '/api/connect', { method: 'POST', headers: { Origin: app.url, 'X-Canvas-Request': '1', Authorization: `Bearer ${app.token}` } });
  const Cookie = connected.headers.get('set-cookie')!.split(';')[0];
  const image = (path: string, session = state.sessionId, headers: Record<string, string> = { Cookie }) =>
    fetch(app.url + '/api/chat-image?' + new URLSearchParams({ session, path }), { headers });
  const filename = 'plot of results.png';
  const outside = join(fixture.otherCwd, filename);
  await mkdir(privateDir, { recursive: true });
  await mkdir(join(fixture.otherCwd, '.codex', 'generated_images'), { recursive: true });
  await mkdir(join(fixture.otherCwd, '.git'), { recursive: true });
  await mkdir(join(fixture.otherCwd, '.canvas'), { recursive: true });
  const large = Buffer.concat([testPng, Buffer.alloc(12 * 1024 * 1024)]);
  await Promise.all([
    writeFile(join(fixture.cwd, filename), testPng), writeFile(outside, testPng),
    writeFile(join(privateDir, 'private.png'), testPng),
    writeFile(join(fixture.otherCwd, '.codex', 'generated_images', 'output.png'), testPng),
    writeFile(join(fixture.otherCwd, '.git', 'plot.png'), testPng),
    writeFile(join(fixture.otherCwd, '.canvas', 'plot.png'), testPng),
    writeFile(join(fixture.otherCwd, 'no-extension'), testPng),
    writeFile(join(fixture.otherCwd, 'large.png'), large),
    writeFile(join(fixture.cwd, 'spoof.png'), '<html>not a PNG</html>'),
    writeFile(join(fixture.cwd, 'plot.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>'),
  ]);
  assert.equal((await image(filename, state.sessionId, {})).status, 401);
  assert.equal((await image(filename, state.sessionId, { Cookie, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const response = await image(filename);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'image/png');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), testPng);
  assert.equal((await image(join(fixture.cwd, filename))).status, 200);
  for (const path of [
    outside, `../other-workspace/${filename}`, pathToFileURL(outside).href, `~/${filename}`,
    join(privateDir, 'private.png'), join(fixture.otherCwd, '.codex', 'generated_images', 'output.png'),
    join(fixture.otherCwd, '.git', 'plot.png'), join(fixture.otherCwd, '.canvas', 'plot.png'),
    join(fixture.otherCwd, 'no-extension'),
  ]) {
    const response = await image(path);
    assert.equal(response.status, 200, path);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), testPng);
  }
  assert.deepEqual(Buffer.from(await (await image(join(fixture.otherCwd, 'large.png'))).arrayBuffer()), large);
  const svg = await image('plot.svg');
  assert.equal(svg.status, 200);
  assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
  assert.match(svg.headers.get('content-security-policy')!, /sandbox; default-src 'none'/);
  for (const path of ['spoof.png', 'hello.txt', 'https://example.test/remote.png', 'not-found.png']) {
    assert.equal((await image(path)).status, 404, path);
  }
  // Symlink creation can require administrative rights on Windows.
  if (process.platform !== 'win32') {
    await symlink(outside, join(fixture.cwd, 'alias.png'));
    assert.equal((await image('alias.png')).status, 200);
    await symlink(join(privateDir, 'private.png'), join(fixture.otherCwd, 'alias-private.png'));
    assert.equal((await image(join(fixture.otherCwd, 'alias-private.png'))).status, 200);
  }
  const other = (await app.agent.open({ cwd: fixture.otherCwd })).state!;
  assert.equal((await image(filename)).status, 404, 'old chat cannot use the newly selected workspace');
  assert.equal((await image(filename, other.sessionId)).status, 200);
});
