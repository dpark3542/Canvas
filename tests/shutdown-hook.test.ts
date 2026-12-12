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
import { createShutdownSchedule, readShutdownHook, runShutdownHook } from '../scripts/shutdown-hook.mjs';

test('the shutdown hook accepts only a successful timezone-qualified timestamp', async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const script = join(fixture.root, 'predicate with spaces.mjs');
  const signal = new AbortController().signal;
  const timestamp = '2026-12-11T18:30:00-05:00';
  await writeFile(script, `console.log('${timestamp}')`);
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
  assert.equal(await runShutdownHook(script, fixture.cwd, signal), Date.parse(timestamp));
  for (const output of ['', 'null', 'true', '2026-12-11T23:00:00', '2026-02-29T00:00:00Z', timestamp + '\nextra']) {
    await writeFile(script, `console.log(${JSON.stringify(output)})`);
    assert.equal(await runShutdownHook(script, fixture.cwd, signal), undefined);
  }
  await writeFile(script, `console.log('${timestamp}'); process.exit(1)`);
  assert.equal(await runShutdownHook(script, fixture.cwd, signal), undefined);
  await writeFile(script, 'setInterval(() => {}, 1_000)');
  assert.equal(await runShutdownHook(script, fixture.cwd, signal, 100), undefined);
});

test('a later deadline moves the cutoff; confirmation schedules no more script calls', () => {
  const schedule = createShutdownSchedule(10);
  assert.equal(schedule.shouldCheck(0), true);
  schedule.record(100, 0);
  assert.equal(schedule.shouldCheck(89), false);
  assert.equal(schedule.shouldCheck(90), true);
  schedule.record(150, 90);
  assert.equal(schedule.due(100), false);
  assert.equal(schedule.shouldCheck(139), false);
  assert.equal(schedule.shouldCheck(140), true);
  schedule.record(150, 140);
  assert.equal(schedule.due(149), false);
  assert.equal(schedule.due(150), true);
  assert.equal(schedule.due(200), true);
  assert.equal(schedule.shouldCheck(150), false);
  assert.equal(schedule.shouldCheck(200), false);
  const handedOff = createShutdownSchedule(10, schedule.snapshot());
  assert.equal(handedOff.shouldCheck(150), false);
  assert.equal(handedOff.due(150), true);
});

test('a backwards or invalid result does not authorize shutdown and retries without a tight loop', () => {
  const schedule = createShutdownSchedule(10);
  schedule.record(100, 0);
  schedule.record(80, 90);
  assert.equal(schedule.due(100), false);
  assert.equal(schedule.shouldCheck(99), false);
  assert.equal(schedule.shouldCheck(100), true);
  schedule.record(undefined, 100);
  assert.equal(schedule.due(105), false);
  assert.equal(schedule.shouldCheck(109), false);
  assert.equal(schedule.shouldCheck(110), true);
  schedule.record(100, 110);
  assert.equal(schedule.due(110), true);
});

async function eventually<T>(check: () => Promise<T | undefined>) {
  for (let i = 0; i < 160; i++) {
    const found = await check();
    if (found !== undefined) return found;
    await delay(50);
  }
  throw new Error('Timed out waiting for the Canvas shutdown hook test.');
}

test('the launcher discards a cleared hook and stops after the confirmed deadline without rerunning the hook',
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
    await writeFile(mode, 'gate');
    await writeFile(script, `
      import { appendFile, readFile } from 'node:fs/promises';
      import { setTimeout as delay } from 'node:timers/promises';
      const mode = await readFile(${JSON.stringify(mode)}, 'utf8');
      await appendFile(${JSON.stringify(marker)}, mode + '\\n');
      if (mode === 'gate') {
        while (!await readFile(${JSON.stringify(release)}, 'utf8').catch(() => '')) await delay(30);
      }
      console.log(mode === 'gate' ? '2020-01-01T00:00:00Z' : mode);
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
    const toggle = async (autoShutdownEnabled: boolean) => {
      const { metadata } = await (await request('bootstrap')).json();
      assert.equal((await request('ui', { ...metadata, autoShutdownEnabled })).status, 200);
    };
    assert.notEqual(boot.metadata.autoShutdownEnabled, true);
    await delay(2800);
    assert.equal(await readRuns(), '', 'a saved script must not run until the setting is on');
    await toggle(true);
    const id = randomUUID();
    const report = async (blocked: boolean, locked?: string, shutdownBlocked?: boolean) => {
      const response = await request('update/status', { id, blocked, locked, shutdownBlocked });
      assert.equal(response.status, 200);
      return response.json();
    };
    await eventually(async () => (await readRuns()).includes('gate\n') ? true : undefined);
    await toggle(false);
    await writeFile(release, 'yes');
    await delay(250);
    assert.equal((await report(false)).phase, 'idle', 'a disabled hook cannot stop Canvas using an outstanding result');
    assert.equal(child.exitCode, null);
    assert.equal((await (await request('bootstrap')).json()).shutdownHook, resolve(script), 'disabling preserves the script path');

    const deadline = Date.now() + 6500;
    const timestamp = new Date(deadline).toISOString();
    await writeFile(mode, timestamp);
    await report(false, undefined, true);
    await toggle(true);
    await eventually(async () => (await readRuns()) === `gate\n${timestamp}\n${timestamp}\n` ? true : undefined);
    // A later result after the cutoff is not read, even if a draft delays shutdown.
    await writeFile(mode, new Date(deadline + 3_600_000).toISOString());
    await delay(Math.max(0, deadline - Date.now()) + 3000);
    assert.equal((await report(false, undefined, true)).phase, 'idle');
    assert.equal(child.exitCode, null);
    assert.equal(await readRuns(), `gate\n${timestamp}\n${timestamp}\n`);
    const generation = await eventually(async () => {
      const status = await report(false);
      return status.phase === 'prepare' && status.shutdown ? status.generation : undefined;
    });
    assert.equal(await readRuns(), `gate\n${timestamp}\n${timestamp}\n`);
    await report(false, generation);
    assert.deepEqual(await exited, [0, null]);
    assert.match(stdout, /Canvas stopped by its auto-shutdown hook/);
    await assert.rejects(request('bootstrap'));
  });
