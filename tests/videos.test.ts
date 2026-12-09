import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { testWebM } from './video.ts';

// A minimal MP4 header is sufficient for testing the server's container check.
const testMp4 = Buffer.from('000000146674797069736f6d000000006d703432000000086d646174', 'hex');

test('workspace video provides authenticated media and byte ranges only for the selected workspace', async t => {
  const fixture = await createFixture();
  const privateDir = join(fixture.cwd, 'app-data');
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: privateDir, codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  const connected = await fetch(app.url + '/api/connect', { method: 'POST', headers: { Origin: app.url, 'X-Canvas-Request': '1', Authorization: `Bearer ${app.token}` } });
  const Cookie = connected.headers.get('set-cookie')!.split(';')[0];
  const video = (path: string, headers: Record<string, string> = {}, method = 'GET', session = state.sessionId) =>
    fetch(app.url + '/api/chat-video?' + new URLSearchParams({ session, path }), { method, headers: { Cookie, ...headers } });
  const filename = 'demo clip.webm';
  const outside = join(fixture.otherCwd, filename);
  await Promise.all([mkdir(privateDir, { recursive: true }), mkdir(join(fixture.cwd, '.codex'))]);
  await Promise.all([
    writeFile(join(fixture.cwd, filename), testWebM), writeFile(outside, testWebM),
    writeFile(join(fixture.cwd, 'demo.mp4'), testMp4), writeFile(join(privateDir, 'private.webm'), testWebM),
    writeFile(join(fixture.cwd, '.codex', 'private.webm'), testWebM), writeFile(join(fixture.cwd, 'bad.mp4'), '<html>not a video</html>'),
    writeFile(join(fixture.cwd, 'mismatch.mp4'), testWebM),
  ]);
  assert.equal((await video(filename, { Cookie: '' })).status, 401);
  assert.equal((await video(filename, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const whole = await video(filename);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('Content-Type'), 'video/webm');
  assert.equal(whole.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(whole.headers.get('Cache-Control'), 'no-store');
  assert.equal(whole.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  assert.equal(whole.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), testWebM);
  const mp4 = await video('demo.mp4');
  assert.equal(mp4.status, 200);
  assert.equal(mp4.headers.get('Content-Type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await mp4.arrayBuffer()), testMp4);
  for (const [range, start, end] of [
    ['bytes=11-30', 11, 30],
    ['bytes=23-', 23, testWebM.length - 1],
    ['bytes=-11', testWebM.length - 11, testWebM.length - 1],
  ] as const) {
    const response = await video(filename, { Range: range });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('Content-Range'), `bytes ${start}-${end}/${testWebM.length}`);
    assert.equal(response.headers.get('Content-Length'), String(end - start + 1));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), testWebM.subarray(start, end + 1));
  }
  const head = await video(filename, { Range: 'bytes=0-11' }, 'HEAD');
  assert.equal(head.status, 206);
  assert.equal(head.headers.get('Content-Length'), '12');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  for (const range of ['bytes=999999999-', 'bytes=3-1', 'bytes=-0', 'bytes=1-2,3-4', 'items=1-2']) {
    const response = await video(filename, { Range: range });
    assert.equal(response.status, 416, range);
    assert.equal(response.headers.get('Content-Range'), `bytes */${testWebM.length}`);
  }
  for (const path of [join(fixture.cwd, filename), outside, `../other-workspace/${filename}`, 'app-data/private.webm', '.codex/private.webm', 'bad.mp4', 'mismatch.mp4', 'https://example.test/remote.webm', 'missing.webm']) {
    assert.equal((await video(path)).status, 404, path);
  }
  if (process.platform !== 'win32') {
    await symlink(outside, join(fixture.cwd, 'alias.webm'));
    assert.equal((await video('alias.webm')).status, 404);
  }
  const other = (await app.agent.open({ cwd: fixture.otherCwd })).state!;
  assert.equal((await video(filename)).status, 404);
  assert.equal((await video(filename, {}, 'HEAD', other.sessionId)).status, 200);
});
