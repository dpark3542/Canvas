import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canvasBuildVersion } from '../scripts/build-version.ts';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const buildVersion = canvasBuildVersion(fileURLToPath(new URL('../', import.meta.url)), version);

test.use({ contextOptions: { reducedMotion: 'reduce' } });

test('collapsed desktop sidebars remain as matching rails with their reopen controls', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    await expect(page.locator('.sidebar-header .sidebar-brand')).toHaveText(buildVersion ? `Canvas ${buildVersion}` : 'Canvas');
    const collapseLeft = page.getByRole('button', { name: 'Collapse sidebar' });
    const expandLeft = page.getByRole('button', { name: 'Expand sidebar' });
    const openDetails = page.getByRole('button', { name: 'Open conversation details' });
    const closeDetails = page.getByRole('button', { name: 'Close conversation details' });

    await expect(openDetails).toBeVisible();
    const openDetailsIcon = (await openDetails.locator('svg path').getAttribute('d'))!;
    await openDetails.focus();
    await page.keyboard.press('Enter');
    await expect(closeDetails).toBeFocused();
    // The panel controls are mirrored on the edges facing the conversation.
    const leftButton = (await collapseLeft.boundingBox())!;
    const rightButton = (await closeDetails.boundingBox())!;
    const leftPanel = (await page.locator('.sidebar-slot').boundingBox())!;
    const rightPanel = (await page.getByRole('complementary', { name: 'Conversation details' }).boundingBox())!;
    expect(rightButton.width).toBe(leftButton.width);
    expect(rightButton.height).toBe(leftButton.height);
    expect(rightButton.y).toBe(leftButton.y);
    expect(rightButton.x - rightPanel.x).toBe(leftPanel.x + leftPanel.width - leftButton.x - leftButton.width);
    await expect(closeDetails.locator('svg')).toHaveAttribute('width', '18');
    await expect(closeDetails.locator('svg path')).toHaveAttribute('d', openDetailsIcon);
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

test('resizes the Details sidebar by pointer and keyboard independently from the Sessions sidebar', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.metadata.update(value => ({ ...value, sidebarWidth: 318, notePolishEnabled: true, contextEnabled: false }));
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const openDetails = page.getByRole('button', { name: 'Open conversation details' });
    const closeDetails = page.getByRole('button', { name: 'Close conversation details' });
    const details = page.getByRole('complementary', { name: 'Conversation details' });
    const resize = page.getByRole('separator', { name: 'Resize Details sidebar' });
    const leftResize = page.getByRole('separator', { name: 'Resize sidebar', exact: true });
    await expect(resize).toHaveCount(0);
    await expect(leftResize).toHaveAttribute('aria-valuenow', '318');
    await openDetails.click();
    await expect(resize).toHaveAttribute('aria-valuenow', '276');
    const handle = (await resize.boundingBox())!;
    const mouseX = handle.x + handle.width / 2;
    const mouseY = handle.y + handle.height / 2;
    await page.mouse.move(mouseX, mouseY);
    await page.mouse.down();
    await page.mouse.move(mouseX - 96, mouseY, { steps: 4 });
    await expect(details).toHaveCSS('width', '372px');
    expect(app.metadata.get().rightPaneWidth).toBeUndefined();
    await page.mouse.up();
    await expect.poll(() => app.metadata.get().rightPaneWidth).toBe(372);
    expect(app.metadata.get()).toMatchObject({ sidebarWidth: 318, notePolishEnabled: true, contextEnabled: false });

    // The arrow keys move the divider in their direction, so Left widens Details.
    await resize.press('ArrowLeft');
    await resize.press('ArrowLeft');
    await resize.press('ArrowRight');
    await expect(resize).toHaveAttribute('aria-valuenow', '388');
    await expect.poll(() => app.metadata.get().rightPaneWidth).toBe(388);
    await closeDetails.click();
    await expect(resize).toHaveCount(0);
    await expect(page.locator('.sidebar-rail-right')).toHaveCSS('width', '48px');
    await page.reload();
    await openDetails.click();
    await expect(details).toHaveCSS('width', '388px');

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(resize).toHaveCount(0);
    await expect(details).toHaveCSS('width', '320px');
    await page.setViewportSize({ width: 1360, height: 900 });
    await expect(details).toHaveCSS('width', '388px');
    await resize.press('End');
    await expect(resize).toHaveAttribute('aria-valuenow', '480');
    await resize.press('Home');
    await expect(resize).toHaveAttribute('aria-valuenow', '220');
    await resize.dblclick();
    await expect(details).toHaveCSS('width', '276px');
    await expect.poll(() => app.metadata.get().rightPaneWidth).toBe(276);
    await expect(leftResize).toHaveAttribute('aria-valuenow', '318');
  } finally {
    await app.close();
    await fixture.close();
  }
});
