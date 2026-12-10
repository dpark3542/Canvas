import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join, delimiter, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixture } from './fixture.ts';
// @ts-expect-error Runtime JavaScript launcher, not bundled into Canvas.
import { readShutdownHook, runShutdownHook } from '../scripts/shutdown-hook.mjs';

test('the shutdown hook receives one literal path and only a successful exit allows stopping', async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const script = join(fixture.root, 'predicate with spaces.mjs');
  const signal = new AbortController().signal;
  await writeFile(script, 'process.exit(0)');
  const config = join(fixture.root, 'hooks.json');
  assert.equal(await readShutdownHook(config), undefined);
  await writeFile(config, '{}');
  assert.equal(await readShutdownHook(config), undefined);
  await writeFile(config, JSON.stringify({ autoShutdown: script }));
  assert.equal(await readShutdownHook(config), script);
  await writeFile(config, JSON.stringify({ autoShutdown: './candidate.mjs' }));
  await assert.rejects(readShutdownHook(config), /absolute path/);
  await writeFile(config, JSON.stringify({ autoShutdown: fixture.root }));
  await assert.rejects(readShutdownHook(config), /existing script/);
  assert.equal(await runShutdownHook(script, fixture.cwd, signal), true);
  await writeFile(script, 'console.log("true"); process.exit(1)');
  assert.equal(await runShutdownHook(script, fixture.cwd, signal), false);
  await writeFile(script, 'setInterval(() => {}, 1_000)');
  assert.equal(await runShutdownHook(script, fixture.cwd, signal, 100), false);
});

async function eventually<T>(check: () => Promise<T | undefined>) {
  for (let i = 0; i < 160; i++) {
    const found = await check();
    if (found !== undefined) return found;
    await delay(50);
  }
  throw new Error('Timed out waiting for the Canvas shutdown hook test.');
}

test('the launcher applies saved hook paths live, and stops only after a fresh check and a draft-free lock',
  { skip: process.platform === 'win32', timeout: 35_000 }, async t => {
    const fixture = await createFixture();
    const marker = join(fixture.root, 'runs');
    const mode = join(fixture.root, 'mode');
    const release = join(fixture.root, 'release');
    const fake = join(fixture.root, 'fake-codex.mjs');
    await writeFile(join(fixture.root, 'codex'), '#!/bin/sh\nexec "$CANVAS_TEST_NODE" "$CANVAS_TEST_CODEX"\n', { mode: 0o700 });
    await writeFile(fake, `
      import { createInterface } from 'node:readline';
      import { FakeCodex } from ${JSON.stringify(new URL('./fake-codex.ts', import.meta.url).href)};
      const codex = new FakeCodex();
      const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
      codex.onNotification(send);
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        try {
          const result = method === 'initialize' ? {} : await codex.request(method, params);
          send({ id, result });
        } catch (error) { send({ id, error: { code: -32000, message: error.message } }); }
      }
    `);
    const script = join(fixture.root, 'predicate with spaces.mjs');
    await writeFile(mode, 'veto');
    await writeFile(script, `
      import { appendFile, readFile } from 'node:fs/promises';
      import { setTimeout as delay } from 'node:timers/promises';
      const mode = await readFile(${JSON.stringify(mode)}, 'utf8');
      await appendFile(${JSON.stringify(marker)}, mode + '\\n');
      if (mode === 'gate') {
        while (!await readFile(${JSON.stringify(release)}, 'utf8').catch(() => '')) await delay(30);
      }
      process.exit(mode === 'veto' ? 1 : 0);
    `);
    const child = spawn(process.execPath, ['scripts/start.mjs'], {
      env: { ...process.env, HOME: fixture.root, PORT: '0', PATH: fixture.root + delimiter + process.env.PATH,
        CANVAS_TEST_NODE: process.execPath, CANVAS_TEST_CODEX: fake, CANVAS_DATA_DIR: join(fixture.root, 'data') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = once(child, 'exit');
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
    child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
    t.after(async () => { if (child.exitCode === null) child.kill(); await exited; await fixture.close(); });
    const launched = await eventually(async () => {
      if (child.exitCode !== null) throw new Error(stderr || stdout);
      return stdout.match(/(http:\/\/127\.0\.0\.1:\d+)\/#([\da-f]{64})/) ?? undefined;
    });
    const [, origin, token] = launched;
    let cookie = '';
    const request = (path: string, body?: object, headers?: object) => fetch(origin + '/api/' + path, {
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      headers: { Cookie: cookie, Origin: origin, 'X-Canvas-Request': '1', 'Content-Type': 'application/json', ...headers },
    });
    assert.equal((await request('shutdown-hook', { path: script })).status, 401);
    const connected = await request('connect', {}, { Authorization: 'Bearer ' + token });
    assert.equal(connected.status, 200);
    cookie = connected.headers.get('set-cookie')!.split(';', 1)[0];
    const boot = await (await request('bootstrap')).json();
    assert.equal(boot.shutdownHook, undefined);
    assert.equal(boot.shutdownHookEditable, true);
    assert.equal(boot.autoUpdateAvailable, undefined);
    const saveHook = (path: string) => request('shutdown-hook', { path });
    assert.equal((await saveHook('./relative.mjs')).status, 400);
    assert.equal((await request('shutdown-hook', { path: script }, { Origin: 'http://example.test' })).status, 403);
    assert.deepEqual(await (await saveHook(script)).json(), { shutdownHook: resolve(script) });
    assert.equal((await (await request('bootstrap')).json()).shutdownHook, resolve(script));
    const readRuns = () => readFile(marker, 'utf8').catch(() => '');
    await delay(2500);
    assert.equal(await readRuns(), '', 'do not run at startup');
    const opened = await request('new', { cwd: fixture.cwd });
    assert.equal(opened.status, 200);
    const { state: { sessionId } } = await opened.json();
    const send = async (message: string) => {
      const response = await request('command', { sessionId, command: { type: 'prompt', message } });
      assert.equal(response.status, 200);
      await response.text();
    };
    await send('first turn');
    await eventually(async () => (await readRuns()).includes('veto\n') ? true : undefined);
    assert.equal((await request('bootstrap')).status, 200);

    await writeFile(mode, 'gate');
    const id = randomUUID();
    const report = async (blocked: boolean, locked?: string, shutdownBlocked?: boolean) => {
      const response = await request('update/status', { id, blocked, locked, shutdownBlocked });
      assert.equal(response.status, 200);
      return response.json();
    };
    await report(false, undefined, true);
    await send('second turn');
    await delay(2500);
    assert.equal(await readRuns(), 'veto\n', 'a saved draft can block evaluating the shutdown predicate without blocking updates');
    await report(false);
    await eventually(async () => (await readRuns()).includes('gate\n') ? true : undefined);
    await send('new turn while an older check is outstanding');
    assert.deepEqual(await (await saveHook('')).json(), { shutdownHook: null });
    await writeFile(release, 'yes');
    await delay(250);
    assert.equal((await report(false)).phase, 'idle', 'a cleared hook cannot stop Canvas using an outstanding verdict');
    assert.equal(child.exitCode, null);
    assert.equal((await (await request('bootstrap')).json()).shutdownHook, undefined);

    await writeFile(mode, 'allow');
    await report(false);
    assert.deepEqual(await (await saveHook(script)).json(), { shutdownHook: resolve(script) });
    const generation = await eventually(async () => {
      const status = await report(false);
      return status.phase === 'prepare' && status.shutdown ? status.generation : undefined;
    });
    assert.equal(await readRuns(), 'veto\ngate\nallow\n');
    await report(false, generation);
    assert.deepEqual(await exited, [0, null]);
    assert.match(stdout, /Canvas stopped by its auto-shutdown hook/);
    await assert.rejects(request('bootstrap'));
  });
