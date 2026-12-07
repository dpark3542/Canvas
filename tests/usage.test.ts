import { test } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { CodexUsageService, quotaLines } from '../server/usage.ts';
import { FakeCodex } from './fake-codex.ts';

const checkedAt = Date.UTC(2026, 10, 28, 12);

test('Codex rate-limit responses render separate primary and secondary resets', () => {
  const lines = quotaLines({ rateLimits: {
    primary: { usedPercent: 12.5, resetsAt: (checkedAt + 3_600_000) / 1000 },
    secondary: { usedPercent: 48.2, resetsAt: checkedAt + 3 * 86_400_000 },
  }, rateLimitResetCredits: { availableCount: 0, credits: [] } })!;
  assert.deepEqual(lines, [
    `5 hr 12.5% used · Reset ${new Date(checkedAt + 3_600_000).toLocaleString([], { hour: 'numeric', minute: '2-digit' })}`,
    `Week 48.2% used · Reset ${new Date(checkedAt + 3 * 86_400_000).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`,
    'Reset none',
  ]);
  assert.equal(quotaLines(null), undefined);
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
  const updates: Array<string[] | undefined> = [];
  const service = new CodexUsageService(codex, lines => updates.push(lines), root);
  t.after(() => service.stop());
  service.setActive(true);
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
  assert(service.current()?.[0].startsWith('5 hr 12.5% used'));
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
  assert.deepEqual(service.current(), ['Open a session to load usage.']);
});
