import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('supervised Canvas enables auto-update by default and changes it live from Settings', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({
    port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: false, codex: fixture.codex,
    supervisor: { token: 'a'.repeat(64), launchToken: 'b'.repeat(64), shutdown: () => {} },
  });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    const toggle = page.getByRole('switch', { name: 'Auto update', exact: true });
    await gear.click();
    await expect(toggle).toBeChecked();
    await expect(page.getByRole('tabpanel', { name: 'General' }).locator(':scope > :last-child')).toHaveAccessibleName('Auto update');
    let navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect.poll(() => app.metadata.get().autoUpdateEnabled).toBe(false);
    await page.reload();
    await gear.click();
    await expect(toggle).not.toBeChecked();
    navigations = 0;
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect.poll(() => app.metadata.get().autoUpdateEnabled).toBe(true);
    expect(navigations).toBe(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('development mode does not offer auto-update or overwrite the saved preference', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({
    port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex,
    supervisor: { token: 'a'.repeat(64), launchToken: 'b'.repeat(64), shutdown: () => {}, updates: false },
  });
  try {
    await app.metadata.update(metadata => ({ ...metadata, autoUpdateEnabled: false }));
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('tabpanel', { name: 'General' })).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Auto update', exact: true })).toHaveCount(0);
    expect(app.metadata.get().autoUpdateEnabled).toBe(false);
  } finally { await app.close(); await fixture.close(); }
});
