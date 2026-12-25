import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('creates and controls a native Codex goal from the composer', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port:0, cwd:fixture.cwd, dataDir:join(fixture.root, 'ui'), dev:true, codex:fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name:'Prompt', exact:true });
    await prompt.fill('/goal Finish the build with passing tests');
    await expect(page.getByRole('button', { name:'Send prompt' })).toBeEnabled();
    await prompt.press('Enter');
    const card = page.getByRole('region', { name:'Goal', exact:true });
    await expect(card).toContainText('Finish the build with passing tests');
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await expect(card.getByTitle('Time spent on goal')).toHaveText('0s');
    await expect(card.getByRole('status')).toHaveClass('sr-only');
    await expect(card.locator('.composer-status-icon')).toHaveAttribute('title', 'Pursuing goal');
    await expect(card.locator('.status-badge.indicator-working')).toBeVisible();
    await expect(prompt).toHaveValue('');
    const composer = page.locator('.composer');
    const stripBox = (await card.boundingBox())!;
    const composerBox = (await composer.boundingBox())!;
    expect(stripBox.width).toBeLessThan(composerBox.width);
    expect(stripBox.y + stripBox.height).toBeGreaterThanOrEqual(composerBox.y);
    expect(stripBox.y).toBeLessThan(composerBox.y);
    await prompt.fill('/goal');
    await prompt.press('Enter');
    const details = card.getByLabel('Goal details');
    await expect(details).toBeFocused();
    await expect(card.locator('.composer-status-detail-panel')).toContainText('Finish the build with passing tests');
    await expect(card.locator('.goal-details-metrics')).toHaveText('0s');
    await page.keyboard.press('Escape');
    await expect(card.locator('.composer-status-detail-panel')).toBeHidden();

    await card.getByRole('button', { name:'Pause goal' }).click();
    await expect(card.getByRole('status')).toHaveText('Paused goal');
    await expect(card.locator('.composer-status-icon')).toHaveAttribute('title', 'Paused goal');
    await expect(card.locator('.status-badge.indicator-paused')).toBeVisible();
    await page.reload();
    await expect(card.getByRole('status')).toHaveText('Paused goal');

    await card.getByRole('button', { name:'Edit goal' }).click();
    await page.getByRole('textbox', { name:'Objective' }).fill('Verify the build');
    await page.getByRole('button', { name:'Save', exact:true }).click();
    await expect(card).toContainText('Verify the build');
    await expect(card.getByRole('status')).toHaveText('Paused goal');

    await page.setViewportSize({ width: 375, height: 720 });
    await card.getByRole('button', { name:'Resume goal' }).click();
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await expect(card.locator('.status-badge.indicator-working')).toBeVisible();
    await expect(prompt).toHaveValue('');
    const { threadId } = fixture.requests.find(r => r.method === 'thread/goal/set')!.params as { threadId: string };
    await fixture.codex.request('thread/goal/set', { threadId, origin: 'user', status: 'complete' });
    await expect(card.getByRole('status')).toHaveText('Goal achieved');
    await expect(card.locator('.status-badge.indicator-read')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Resume goal' })).toHaveCount(0);
    const retry = card.getByRole('button', { name:'Retry goal' });
    await expect(retry).toBeInViewport();
    await retry.click();
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await expect(card).toContainText('Verify the build');
    await expect(retry).toHaveCount(0);
    await expect(card.getByRole('button', { name:'Pause goal' })).toBeVisible();
    await expect(prompt).toHaveValue('');
    await page.reload();
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await fixture.codex.request('thread/goal/set', { threadId, origin:'user', status:'complete' });
    await expect(retry).toBeVisible();
    await prompt.fill('/goal retry');
    await prompt.press('Enter');
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await expect(prompt).toHaveValue('');
    const clear = card.getByRole('button', { name:'Clear goal' });
    await expect(clear).toBeInViewport();
    await clear.click();
    await expect(card).toHaveCount(0);
    expect(fixture.requests.filter(r => r.method === 'turn/start')).toHaveLength(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});
