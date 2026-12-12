import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('Hooks lists review state and offers Trust and Remove, without Create or managed changes', async ({ page }) => {
  const fixture = await createFixture();
  const request = fixture.codex.request.bind(fixture.codex);
  const hash = 'sha256:' + '0'.repeat(64);
  const project = { key: 'C:\\work\\a.b\\.codex\\hooks.json:stop:0:0', currentHash: hash, enabled: true,
    eventName: 'stop', source: 'project', sourcePath: 'C:\\work\\a.b\\.codex\\hooks.json', isManaged: false, trustStatus: 'untrusted',
    handlerType: 'command', command: './scripts/check-build.sh', timeoutSec: 60 };
  const managed = { ...project, key: 'fixture-managed', eventName: 'sessionStart', source: 'system', isManaged: true, trustStatus: 'managed' };
  const writes: { edits: { keyPath: string; value: unknown }[]; reloadUserConfig: boolean; filePath?: string }[] = [];
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'hooks/list') return { data: [{ cwd: fixture.cwd, hooks: [project, managed] }] } as T;
    if (method === 'config/batchWrite') {
      const input = params as typeof writes[number];
      writes.push(input);
      if (input.edits[0].value === false) project.enabled = false;
      else project.trustStatus = 'trusted';
      return {} as T;
    }
    return request<T>(method, params);
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const sessionId = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await page.goto(`${app.url}/#${app.token}`);
    const trigger = page.getByRole('button', { name: 'Hooks, 1 needs review', exact: true });
    await expect(trigger.locator('svg')).toBeVisible();
    await expect(trigger).toHaveText('1');
    const settings = page.getByRole('button', { name: 'Settings', exact: true }).locator('svg');
    const hookIcon = trigger.locator('svg');
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(hookIcon).toHaveCSS('color', await settings.evaluate(el => getComputedStyle(el).color));
      const [gear, hook] = await Promise.all([settings.boundingBox(), hookIcon.boundingBox()]);
      expect(hook?.y).toBe(gear?.y);
      expect(hook?.height).toBe(gear?.height);
    }
    await trigger.focus();
    await trigger.press('Enter');
    const panel = page.locator('.hooks-popover');
    await expect(panel.getByText('Codex Hooks', { exact: true })).toBeVisible();
    await expect(panel.getByText('Canvas Hooks', { exact: true })).toHaveCount(0);
    await expect(panel.getByRole('region', { name: 'Auto-shutdown hook' })).toHaveCount(0);
    const row = panel.getByRole('region', { name: 'Stop hook' });
    await expect(row.getByText('Needs review · Skipped')).toBeVisible();
    await expect(row.getByText(project.command, { exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: /Create/i })).toHaveCount(0);
    await expect(panel.getByRole('region', { name: 'SessionStart hook' }).getByRole('button')).toHaveCount(0);
    async function post(body: object) {
      return page.evaluate(async input => {
        const r = await fetch('/api/hooks', { method: 'POST', headers: { 'X-Canvas-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
        return r.status;
      }, body);
    }
    expect(await post({ sessionId, key: project.key, hash: 'sha256:' + 'f'.repeat(64), action: 'trust' })).toBe(409);
    expect(await post({ sessionId, key: managed.key, hash, action: 'remove' })).toBe(409);
    expect(await post({ sessionId: 'stale-chat', key: project.key, hash, action: 'trust' })).toBe(409);
    expect(writes).toHaveLength(0);
    await row.getByRole('button', { name: 'Trust', exact: true }).click();
    await expect(row.getByText('Trusted', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Hooks', exact: true })).toHaveText('');
    expect(writes[0]).toEqual({ edits: [{ keyPath: `hooks.state.${JSON.stringify(project.key)}.trusted_hash`, mergeStrategy: 'upsert', value: hash }], reloadUserConfig: true });
    const remove = row.getByRole('button', { name: 'Remove', exact: true });
    await expect(remove.locator('svg')).toBeVisible();
    await expect(remove).toHaveText('');
    await remove.click();
    await expect(row).toHaveCount(0);
    expect(writes[1]).toEqual({ edits: [{ keyPath: `hooks.state.${JSON.stringify(project.key)}.enabled`, mergeStrategy: 'upsert', value: false }], reloadUserConfig: true });
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  } finally { await app.close(); await fixture.close(); }
});

test('Canvas Hooks only appears when auto-shutdown is enabled, even without Codex hooks', async ({ page }) => {
  const fixture = await createFixture();
  const shutdownHook = join(fixture.root, 'idle check.mjs');
  const shutdownHookConfig = join(fixture.root, 'hooks.json');
  await writeFile(shutdownHook, 'process.exit(1)');
  await writeFile(shutdownHookConfig, JSON.stringify({ unrelated: true }));
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true,
    codex: fixture.codex, supervisor: { token: 'a'.repeat(64), launchToken: 'b'.repeat(64), shutdownHookConfig, updates: false, shutdown() {} } });
  try {
    await page.route('**/api/hooks', route => route.fulfill({ json: { available: false, hooks: [] } }));
    await page.goto(`${app.url}/#${app.token}`);
    const hooks = page.getByRole('button', { name: 'Hooks', exact: true });
    const settings = page.getByRole('button', { name: 'Settings', exact: true });
    const toggle = page.getByRole('switch', { name: 'Auto-shutdown' });
    const panel = page.locator('.hooks-popover');
    await hooks.click();
    await expect(panel.getByText('Unavailable', { exact: true })).toBeVisible();
    await expect(panel.getByText('Canvas Hooks', { exact: true })).toHaveCount(0);
    await settings.click();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await hooks.click();
    await expect(panel.getByText('Canvas Hooks', { exact: true })).toBeVisible();
    const hook = panel.getByRole('region', { name: 'Auto-shutdown hook' });
    const path = hook.getByRole('textbox', { name: 'Script path' });
    const save = hook.getByRole('button', { name: 'Save', exact: true });
    await expect(hook.getByText('Not configured', { exact: true })).toBeVisible();
    await path.fill('./relative.mjs');
    await save.click();
    await expect(hook.getByRole('alert')).toContainText('absolute path');

    await path.fill(shutdownHook);
    await path.press('Enter');
    await expect(hook.getByText('Configured', { exact: true })).toBeVisible();
    expect(JSON.parse(await readFile(shutdownHookConfig, 'utf8'))).toEqual({ unrelated: true, autoShutdown: shutdownHook });
    await page.reload();
    await hooks.click();
    await expect(path).toHaveValue(shutdownHook);
    await settings.click();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await hooks.click();
    await expect(panel.getByText('Canvas Hooks', { exact: true })).toHaveCount(0);
    await settings.click();
    await toggle.click();
    await hooks.click();
    await expect(path).toHaveValue(shutdownHook);
    await path.clear();
    await save.click();
    await expect(hook.getByText('Not configured', { exact: true })).toBeVisible();
    expect(JSON.parse(await readFile(shutdownHookConfig, 'utf8'))).toEqual({ unrelated: true });
  } finally { await app.close(); await fixture.close(); }
});
