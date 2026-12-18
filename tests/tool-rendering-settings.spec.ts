import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('unified settings saves a tool rule and applies it to live and completed activity after reload', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const settings = () => page.getByRole('button', { name: 'Settings', exact: true });
    await settings().click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(dialog.getByRole('tab')).toHaveText(['General', 'Hooks', 'MCP', 'Tool rendering']);
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    await dialog.getByRole('button', { name: 'New rule' }).click();
    await dialog.getByLabel('Target').fill('npm');
    await dialog.getByLabel('Icon', { exact: true }).fill('💡');
    await dialog.getByLabel('Headline').fill('Checking {command}');
    await dialog.getByLabel('Input', { exact: true }).selectOption('text');
    await dialog.getByLabel('Output', { exact: true }).selectOption('text');
    // Tab switches do not destroy an unsubmitted rule.
    await dialog.getByRole('tab', { name: 'General' }).click();
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    await expect(dialog.getByLabel('Headline')).toHaveValue('Checking {command}');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => app.metadata.get().toolRenderingRules?.[0]?.headline).toBe('Checking {command}');
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    await page.reload();
    await settings().click();
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    await dialog.getByRole('button', { name: 'npm', exact: true }).click();
    await expect(dialog.getByLabel('Headline')).toHaveValue('Checking {command}');
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    fixture.codex.addProgressCommand('npm test');
    await expect(page.locator('.live-work-preview')).toContainText('Checking npm test');
    await expect(page.locator('.live-work-preview [data-tool-icon="custom"]')).toHaveText('💡');
    fixture.releaseTools();
    await page.getByRole('button', { name: /^Worked/ }).click();
    await expect(page.locator('.work-log-details')).toContainText('Checking npm test');
    await expect(page.locator('.work-log-details [data-tool-icon="custom"]')).toHaveText('💡');
    await settings().click();
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    await dialog.getByRole('button', { name: 'Delete rule npm' }).click();
    await expect.poll(() => app.metadata.get().toolRenderingRules?.length).toBe(0);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.locator('.work-log-details')).toContainText('npm test');
    await expect(page.locator('.work-log-details [data-tool-icon="custom"]')).toHaveCount(0);
  } finally {
    fixture.releaseTools(); await page.close(); await app.close(); await fixture.close();
  }
});
