import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createCanvasServer, controlCommand, launchPort, sameSecret } from '../server/index.ts';

test('all agent APIs require launch authentication and same-origin mutation headers', async t => {
  await mkdir(resolve('.cache'), { recursive: true });
  const directory = await mkdtemp(resolve('.cache/security-'));
  const app = await createCanvasServer({ port: 0, cwd: directory, dataDir: 'canvas-ui' });
  assert.equal(app.metadata.path, resolve(directory, 'canvas-ui', 'ui.json'));
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const post = (path: string, headers: Record<string, string>, input = {}) => fetch(app.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input),
  });
  const trusted = { Origin: app.url, 'X-Canvas-Request': '1' };
  assert.equal((await fetch(app.url + '/api/bootstrap')).status, 401);
  assert.equal((await post('/api/new', trusted, { cwd: directory })).status, 401);
  assert.equal((await post('/api/history', trusted, { sessionId: 'x', before: 'x:1' })).status, 401);
  assert.equal((await post('/api/rewrite', trusted, { sessionId: 'x', revision: 'x', position: 0, text: 'not authorized' })).status, 401);
  assert.equal((await post('/api/read', trusted, { path: '/not-authorized', completed: 1 })).status, 401);
  assert.equal((await post('/api/connect', trusted)).status, 403);
  const connected = await post('/api/connect', { ...trusted, Authorization: `Bearer ${app.token}` });
  assert.equal(connected.status, 200);
  const setCookie = connected.headers.get('set-cookie')!;
  assert(setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict'));
  const Cookie = setCookie.split(';')[0];
  assert.equal((await post('/api/new', { ...trusted, Cookie, Origin: 'https://attacker.example' })).status, 403);
  assert.equal((await post('/api/history', { ...trusted, Cookie, Origin: 'https://attacker.example' }, { sessionId: 'x', before: 'x:1' })).status, 403);
  assert.equal((await post('/api/new', { Cookie, Origin: app.url })).status, 403);
  assert.equal((await post('/api/new', { Cookie, 'X-Canvas-Request': '1' })).status, 403);
  assert.equal((await fetch(app.url + '/api/events', { headers: { Cookie, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const rebinding = await new Promise<number>((done, fail) => {
    const req = httpRequest(app.url + '/api/bootstrap', { headers: { Cookie, Host: 'rebound.example' } }, res => { res.resume(); done(res.statusCode!); });
    req.on('error', fail); req.end();
  });
  assert.equal(rebinding, 403);
  assert.equal((await fetch(app.url + '/api/bootstrap', { headers: { Cookie: 'canvas_bad=wrong' } })).status, 401);
  assert.equal((await post('/api/command', { ...trusted, Cookie }, { sessionId: 'x', command: { type: 'bash', command: 'echo must-not-run' } })).status, 400);
  assert.equal((await fetch(app.url + '/.canvas/ui.json', { headers: { Cookie } })).status, 404);
  assert.equal((await fetch(app.url + '/%2e%2e%5cpackage.json', { headers: { Cookie } })).status, 404);
  const html = await fetch(app.url + '/');
  assert.equal(html.headers.get('x-frame-options'), 'DENY');
  assert(html.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
  assert.equal(html.headers.get('referrer-policy'), 'no-referrer');
});
test('command validation strips unrelated fields; secret comparison handles unequal lengths', () => {
  assert.deepEqual(controlCommand({ type: 'prompt', message: 'hi', id: 'injected-id', streamingBehavior: 'bad' }), { type: 'prompt', message: 'hi' });
  assert.throws(() => controlCommand({ type: 'prompt', message: [] }), /Missing message/);
  assert.throws(() => controlCommand({ type: 'prompt', message: 'hi', images: 'bad' }), /images/);
  assert.throws(() => controlCommand({ type: 'set_thinking_level', level: 'invented' }), /Invalid thinking/);
  assert.throws(() => controlCommand({ type: 'switch_session', sessionPath: '/unvalidated' }), /Unsupported/);
  assert(sameSecret('abc', 'abc'));
  assert(!sameSecret(undefined, 'abc'));
  assert(!sameSecret('ab', 'abc'));
  assert(!sameSecret('abd', 'abc'));
  assert.equal(launchPort([], { PORT: '5174' }), 5174);
  assert.equal(launchPort(['--dev', '--port=0'], { PORT: '5174' }), 0);
  assert.equal(launchPort(['--port', '5175']), 5175);
  assert.throws(() => launchPort(['--port', 'not-a-port']), /Port must/);
  assert.throws(() => launchPort(['--port']), /Missing port/);
});
