import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

test('collapsed desktop sidebars remain as matching rails with their reopen controls', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const collapseLeft = page.getByRole('button', { name: 'Collapse sidebar' });
    const expandLeft = page.getByRole('button', { name: 'Expand sidebar' });
    const openDetails = page.getByRole('button', { name: 'Open conversation details' });
    const closeDetails = page.getByRole('button', { name: 'Close conversation details' });

    await expect(openDetails).toBeVisible();
    await openDetails.focus();
    await page.keyboard.press('Enter');
    await expect(closeDetails).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(openDetails).toBeFocused();

    await collapseLeft.focus();
    await page.keyboard.press('Enter');
    await expect(expandLeft).toBeFocused();
    await expect(page.locator('.sidebar-rail-left').getByRole('button')).toHaveAccessibleName('Expand sidebar');
    await expect(page.locator('.sidebar-rail-right').getByRole('button')).toHaveAccessibleName('Open conversation details');
    await expect(page.locator('.session-header').getByRole('button', { name: /expand sidebar|conversation details/i })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Sessions' })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeEditable();
    const left = (await page.locator('.sidebar-rail-left').boundingBox())!;
    const right = (await page.locator('.sidebar-rail-right').boundingBox())!;
    const main = (await page.getByRole('main').boundingBox())!;
    expect(left.x).toBe(0);
    expect(left.width).toBeGreaterThan(30);
    expect(right.width).toBe(left.width);
    expect(right.height).toBe(left.height);
    expect(main.x).toBe(left.width);
    expect(right.x).toBe(main.x + main.width);
    expect(right.x + right.width).toBe(page.viewportSize()!.width);

    await page.keyboard.press('Enter');
    await expect(collapseLeft).toBeFocused();
    await expect(page.getByRole('navigation', { name: 'Sessions' })).toBeVisible();
    await expect(openDetails).toBeVisible();
  } finally {
    await app.close();
    await fixture.close();
  }
});
