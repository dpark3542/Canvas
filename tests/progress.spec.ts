import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('only a long run shows one progress checklist, with finished work collapsed', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const live = page.locator('.work-log[data-work-state="working"]');
    const checklist = page.getByRole('list', { name: 'Progress checklist' });
    await prompt.fill('short-progress-checklist');
    await prompt.press('Enter');
    await expect(live.getByText('Checking the sidebar.')).toBeVisible();
    await expect(checklist).toHaveCount(0);
    expect(fixture.codex.progressInjections).toHaveLength(0);
    fixture.releaseThoughts();
    await expect(live).toHaveCount(0);
    await prompt.fill('long-progress-checklist');
    await prompt.press('Enter');
    await expect(live).toHaveCount(1);
    await expect(live.getByRole('list', { name: 'Progress checklist' })).toBeVisible();
    expect(fixture.codex.progressInjections).toHaveLength(1);
    expect(fixture.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(2);
    await expect(live.locator('.live-work-preview')).toHaveText('Checking the sidebar.');
    await expect(live.locator('.live-work-preview + .progress-checklist')).toBeVisible();
    await expect(checklist.getByRole('listitem')).toHaveCount(4);
    await expect(checklist.locator('[data-step-status="inProgress"]')).toContainText('Review the diff');
    fixture.codex.updateProgress([
      { step: 'Reproduce the session reorder bug', status: 'completed' },
      { step: 'Fix drag activation', status: 'completed' },
      { step: 'Run browser tests', status: 'inProgress' },
      { step: 'Review the diff', status: 'pending' },
    ]);
    await expect(checklist.locator('[data-step-status="inProgress"]')).toContainText('Run browser tests');
    await expect(checklist).toHaveCount(1);
    if (process.env.CANVAS_TEST_PROGRESS_SCREENSHOT) await page.screenshot({ path: process.env.CANVAS_TEST_PROGRESS_SCREENSHOT });
    fixture.releaseThoughts();
    await expect(live).toHaveCount(0);
    await expect(checklist).toHaveCount(0);
    await page.getByRole('button', { name: /^Worked/ }).last().click();
    await expect(checklist.getByRole('listitem')).toHaveCount(4);
    await expect(checklist.getByText('Not completed:', { exact: true })).toHaveCount(2);
  } finally {
    await app.close();
    await fixture.close();
  }
});
