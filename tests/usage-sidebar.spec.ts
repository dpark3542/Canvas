import { test, expect } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('shows the Usage panel only while the Codex auth file exists', async ({ page }) => {
  const fixture = await createFixture();
  const originalHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(fixture.root, 'codex-home');
  await mkdir(process.env.CODEX_HOME);
  const auth = join(process.env.CODEX_HOME, 'auth.json');

  try {
    const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
    try {
      const chat = seedHistory(fixture.codex, fixture.cwd, 1).path;
      await app.agent.open({ path: chat });
      await page.goto(`${app.url}/#${app.token}`);
      const usage = page.getByRole('status', { name: 'Usage', exact: true });
      const settings = page.getByRole('button', { name: 'Settings', exact: true });
      await expect(page.getByRole('navigation', { name: 'Sessions' })).toBeVisible();
      await expect(usage).toHaveCount(0);
      await expect(settings).toBeVisible();

      await writeFile(auth, 'not real credentials');
      const table = usage.getByRole('table', { name: 'Usage limits' });
      await expect(table.getByRole('columnheader')).toHaveText(['Window', 'Used', 'Resets']);
      const primary = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: '5 hr', exact: true }) });
      const weekly = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Week', exact: true }) });
      await expect(primary.getByRole('cell').first()).toHaveText('12.5%');
      await expect(weekly.getByRole('cell').first()).toHaveText('48.2%');
      await expect(primary.getByRole('cell').last()).not.toBeEmpty();
      await expect(table.getByRole('rowheader', { name: 'Manual reset' })).toBeVisible();
      const primaryUsed = (await primary.getByRole('cell').first().boundingBox())!;
      const weeklyUsed = (await weekly.getByRole('cell').first().boundingBox())!;
      expect(primaryUsed.x + primaryUsed.width).toBe(weeklyUsed.x + weeklyUsed.width);
      const footer = page.locator('.sidebar-footer');
      await expect(usage).toHaveCSS('border-bottom-width', await footer.evaluate(el => getComputedStyle(el).borderTopWidth));
      await expect(usage).toHaveCSS('border-bottom-color', await footer.evaluate(el => getComputedStyle(el).borderTopColor));
      const footerBounds = (await footer.boundingBox())!;
      const usageBounds = (await usage.boundingBox())!;
      expect(usageBounds.x).toBe(footerBounds.x);
      expect(usageBounds.width).toBe(footerBounds.width);
      expect((await settings.boundingBox())!.y).toBeGreaterThanOrEqual(usageBounds.y + usageBounds.height);

      await rm(auth);
      await expect(usage).toHaveCount(0);
      await expect(settings).toBeVisible();
    } finally {
      await page.close();
      await app.close();
    }
  } finally {
    if (originalHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalHome;
    await fixture.close();
  }
});

test('an empty Sessions sidebar and Settings have no description text', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const sessions = page.getByRole('navigation', { name: 'Sessions' });
    await expect(sessions).toHaveText('Unsorted');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByLabel('Canvas settings', { exact: true });
    await expect(settings.getByRole('switch')).toHaveCount(2);
    await expect(settings.locator('p')).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});
