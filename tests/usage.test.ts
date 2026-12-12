import { test } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { CodexUsageService, quotaReadout } from '../server/usage.ts';
import type { UsageReadout } from '../shared.ts';
import { FakeCodex } from './fake-codex.ts';

const checkedAt = Date.UTC(2026, 10, 28, 12);

test('uses weekday for quota and reset times up to one week away, and a date after that', () => {
  const hour = 3_600_000;
  const soon = checkedAt + hour, withinWeek = checkedAt + 6 * 24 * hour, late = checkedAt + 8 * 24 * hour;
  const limits = { primary: { usedPercent: 12.5, resetsAt: soon / 1000 }, secondary: { usedPercent: 48.2, resetsAt: late } };
  const readout = quotaReadout({ rateLimits: limits, rateLimitResetCredits: {
    availableCount: '2', credits: [{ expiresAt: late }, { expiresAt: new Date(withinWeek).toISOString() }],
  } }, checkedAt)!;
  const weekday = (time: number) => new Date(time).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const date = (time: number) => new Date(time).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  assert.deepEqual(readout.rows, [
    { label: '5 hr', value: '12.5%', resets: weekday(soon) },
    { label: 'Week', value: '48.2%', resets: date(late) },
    { label: 'Reset', value: '2', resets: weekday(withinWeek) },
  ]);
  assert.deepEqual(quotaReadout({ rateLimits: limits }, checkedAt, readout)?.rows?.at(-1), readout.rows?.at(-1));
  assert.deepEqual(quotaReadout({ rateLimits: limits, rateLimitResetCredits: { availableCount: 0 } }, checkedAt)?.rows?.at(-1),
    { label: 'Reset', value: '0', resets: '—' });
  assert.deepEqual(quotaReadout({ rateLimits: limits }, checkedAt)?.rows?.at(-1),
    { label: 'Reset', value: '—', resets: '—' });
  assert.equal(quotaReadout(null), undefined);
});

test('usage service reads quotas only when a Codex auth file is present', async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-usage-'));
  const originalHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = 'codex';
  t.after(async () => {
    if (originalHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalHome;
    await rm(root, { recursive: true, force: true });
  });

  const codex = new FakeCodex();
  await codex.start();
  const updates: Array<UsageReadout | undefined> = [];
  const service = new CodexUsageService(codex, lines => updates.push(lines), root);
  t.after(() => service.stop());
  assert.equal(service.current(), undefined);
  assert.equal(codex.requests.length, 0);
  assert.equal(updates.length, 0);

  const authPath = join(root, 'codex', 'auth.json');
  await mkdir(authPath, { recursive: true });
  await service.refresh();
  assert.equal(service.current(), undefined, 'a directory is not an auth file');
  assert.equal(codex.requests.length, 0);

  await rm(authPath, { recursive: true });
  await writeFile(authPath, 'not real credentials');
  await service.refresh();
  assert.equal(service.current()?.rows?.[0].value, '12.5%');
  assert.equal(codex.requests.filter(request => request.method === 'account/rateLimits/read').length, 1);

  await rm(authPath);
  await service.refresh();
  assert.equal(updates.at(-1), undefined);
  assert.equal(service.current(), undefined);
  assert.equal(codex.requests.filter(request => request.method === 'account/rateLimits/read').length, 1);
});

test('usage checks .codex in the platform home when CODEX_HOME is unset', async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-usage-home-'));
  const homeVariable = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const previousHome = process.env[homeVariable];
  const previousCodexHome = process.env.CODEX_HOME;
  process.env[homeVariable] = root;
  delete process.env.CODEX_HOME;
  t.after(async () => {
    if (previousHome === undefined) delete process.env[homeVariable];
    else process.env[homeVariable] = previousHome;
    if (previousCodexHome !== undefined) process.env.CODEX_HOME = previousCodexHome;
    await rm(root, { force: true, recursive: true });
  });

  const codex = new FakeCodex();
  const service = new CodexUsageService(codex, () => {}, join(root, 'workspace'));
  t.after(() => service.stop());
  assert.equal(service.current(), undefined);
  await mkdir(join(root, '.codex'));
  await writeFile(join(root, '.codex', 'auth.json'), '');
  assert.deepEqual(service.current(), { status: 'Loading usage…' });
});

test('usage fetches at startup and every five minutes, then stops polling when closed', async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-startup-usage-'));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, 'auth.json'), 'fixture, never read by Canvas');
  t.mock.timers.enable({ apis: ['setInterval'] });
  const codex = new FakeCodex();
  await codex.start();
  const service = new CodexUsageService(codex, () => {}, root);
  t.after(() => service.stop());
  const reads = () => codex.requests.filter(({ method }) => method === 'account/rateLimits/read').length;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(reads(), 1);
  assert.equal(service.current()?.rows?.[0].value, '12.5%');
  t.mock.timers.tick(299_999);
  assert.equal(reads(), 1);
  t.mock.timers.tick(1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(reads(), 2);
  service.stop();
  t.mock.timers.tick(600_000);
  assert.equal(reads(), 2);
});
