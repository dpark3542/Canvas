import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

async function withFixture(page: Page, action: () => Promise<void>) {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await action();
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
}
async function submit(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send prompt' }).click();
}

test('groups exploration and MCP separately and expands shell output on demand', async ({ page }) => {
  await withFixture(page, async () => {
    await submit(page, 'codex-tool-activity');
    await expect(page.getByText('All fixture tools completed.', { exact: true })).toBeVisible();
    await expect(page.locator('.work-log-summary')).toHaveText('Explored 1 file, 1 search · Ran 1 command · Used 1 integration');
    await expect(page.getByText('Fixture shell output', { exact: true })).toHaveCount(0);
    await page.getByTitle('Show activity').click();
    const details = page.locator('.work-log-details');
    await expect(details.locator(':scope > .tool-cluster > summary').first()).toContainText('Explored');
    const shell = details.locator(':scope > .activity-item').filter({ hasText: 'npm test' });
    await shell.locator('summary').first().click();
    await expect(shell.getByText('Fixture shell output', { exact: true })).toBeVisible();
    await details.locator('.tool-cluster > summary').filter({ hasText: 'Used OpenAI Developer Docs' }).click();
    const integration = details.locator('.tool-cluster').filter({ hasText: 'Used OpenAI Developer Docs' });
    await expect(integration.locator('.tool-block > summary')).toHaveCount(2);
    await expect(integration.locator('.tool-block > summary').first()).toBeVisible();
  });
});

test('skips empty thinking entries and keeps a real summary when completion omits it', async ({ page }) => {
  await withFixture(page, async () => {
    await submit(page, 'missing-thinking');
    await expect(page.getByText('Fixture answer after reasoning.', { exact: true })).toBeVisible();
    await page.getByTitle('Show activity').click();
    const reasoning = page.getByRole('group', { name: 'Reasoning', exact: true });
    await expect(reasoning).toHaveCount(2);
    await expect(reasoning.nth(0)).toHaveText('A real streamed summary.');
    await expect(reasoning.nth(1)).toHaveText('A retained summary.');
    await expect(page.getByText('Thinking is not available for this response.')).toHaveCount(0);

    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.getByRole('button', { name: 'Create chat', exact: true }).click();
    await page.getByRole('button', { name: /^missing-thinking Finished/ }).click();
    await page.getByTitle('Show activity').click();
    await expect(reasoning).toHaveCount(1);
    await expect(reasoning).toHaveText('A retained summary.');
  });
});
