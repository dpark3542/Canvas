import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('only a long run shows one progress checklist, with finished work collapsed', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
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
    await expect(checklist).toHaveCSS('animation-name', 'surface-reveal');
    expect(fixture.codex.progressInjections).toHaveLength(1);
    expect(fixture.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(2);
    await expect(live.getByRole('button', { name: 'Working…', exact: true })).toBeVisible();
    await expect(checklist.locator('[data-step-status="inProgress"] .live-work-preview')).toHaveText('Checking the sidebar.');
    await expect(checklist.getByRole('listitem')).toHaveCount(4);
    await expect(checklist.locator('[data-step-status="inProgress"]')).toContainText('Review the diff');
    fixture.codex.addProgressCommand('git diff --check');
    await expect(checklist.locator('[data-step-status="inProgress"] .live-work-preview')).toContainText('git diff --check');
    fixture.codex.addProgressProse('The diff is ready.');
    fixture.codex.updateProgress([
      { step: 'Reproduce the session reorder bug', status: 'completed' },
      { step: 'Fix drag activation', status: 'completed' },
      { step: 'Run browser tests', status: 'inProgress' },
      { step: 'Review the diff', status: 'completed' },
      { step: 'Verify on Windows', status: 'pending' },
    ]);
    fixture.codex.addProgressCommand('npm test');
    await expect(checklist.locator('[data-step-status="inProgress"]')).toContainText('Run browser tests');
    await expect(checklist.locator('[data-step-status="inProgress"] .live-work-preview')).toContainText('npm test');
    expect(await checklist.getByRole('listitem').evaluateAll(rows => rows.map(row => row.getAttribute('data-step-status'))))
      .toEqual(['completed', 'completed', 'completed', 'inProgress', 'pending']);
    await expect(checklist.locator('[data-step-status="completed"] .status-badge.indicator-read')).toHaveCount(3);
    await expect(checklist.locator('[data-step-status="inProgress"] .status-badge.indicator-working')).toHaveCount(1);
    await expect(checklist.locator('[data-step-status="pending"] .status-badge.indicator-open')).toHaveCount(1);
    await expect(checklist.locator('.progress-step-duration')).toHaveCount(2);
    await expect(checklist).toHaveCount(1);
    if (process.env.CANVAS_TEST_PROGRESS_COLLAPSED_SCREENSHOT) await live.screenshot({ path: process.env.CANVAS_TEST_PROGRESS_COLLAPSED_SCREENSHOT });
    const disclosure = live.getByRole('button', { name: 'Working…', exact: true });
    await disclosure.click();
    await expect(checklist.getByRole('listitem').filter({ hasText: 'Review the diff' }).locator('.progress-step-activity')).toContainText('git diff --check');
    await expect(checklist.locator('[data-step-status="inProgress"] .progress-step-activity')).toContainText('npm test');
    const expandedActivity = checklist.locator('[data-step-status="inProgress"] .progress-step-activity .motion-expand').first();
    await expect(expandedActivity).toHaveCSS('animation-name', 'activity-expand');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(expandedActivity).toHaveCSS('animation-name', 'none');
    await expect(checklist).toHaveCSS('animation-name', 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    if (process.env.CANVAS_TEST_PROGRESS_SCREENSHOT) await live.screenshot({ path: process.env.CANVAS_TEST_PROGRESS_SCREENSHOT });
    await disclosure.click();
    fixture.releaseThoughts();
    await expect(live).toHaveCount(0);
    await expect(checklist).toHaveCount(0);
    await page.getByRole('button', { name: /^Worked/ }).last().click();
    await expect(checklist.getByRole('listitem')).toHaveCount(5);
    await expect(checklist.getByText('Not completed:', { exact: true })).toHaveCount(2);
  } finally {
    await app.close();
    await fixture.close();
  }
});
