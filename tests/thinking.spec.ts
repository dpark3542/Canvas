import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test.use({ viewport: { width: 390, height: 844 } });

test('shows only normal-weight summary titles and one line in the live preview', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('thinking-wrap');
    await expect(page.getByRole('button', { name: 'Send prompt' })).toBeEnabled();
    await prompt.press('Enter');

    const latest = 'Evaluating the updated layout across a deliberately narrow viewport with a long summary title';
    const preview = page.locator('.reasoning-preview .reasoning-title');
    await expect(preview).toHaveText(latest);
    await expect(preview).toHaveCSS('font-weight', '400');
    await expect(preview).toHaveCSS('white-space', 'nowrap');
    await expect(preview).toHaveCSS('text-overflow', 'ellipsis');
    await expect(page.getByText(/the summary body|Raw content|earlier part|content fragment|Untitled summary|Unrelated raw title|Emphasis in body/)).toHaveCount(0);

    await page.getByRole('button', { name: /^Working/ }).click();
    const rows = page.getByRole('group', { name: 'Reasoning', exact: true }).locator('.reasoning-title');
    await expect(rows).toHaveText(['Checking layout', latest]);
    await expect(rows.last()).toHaveCSS('font-weight', '400');
    await expect(rows.last()).not.toHaveCSS('white-space', 'nowrap');
    await expect(page.getByText(/the summary body|Raw content|earlier part|content fragment|Untitled summary|Unrelated raw title|Emphasis in body/)).toHaveCount(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('shows plain native summaries without a formatted title', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('body-only-reasoning');
    await prompt.press('Enter');
    const summary = 'Checking an unformatted summary. Continuing to inspect the issue.';
    await expect(page.locator('.reasoning-preview .reasoning-title')).toHaveText(summary);
    await page.getByRole('button', { name: /^Working/ }).click();
    await expect(page.getByRole('group', { name: 'Reasoning', exact: true })).toHaveText(summary);
    await expect(page.getByText('Unrelated raw title')).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});
