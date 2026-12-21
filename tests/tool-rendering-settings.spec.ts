import { test, expect } from '@playwright/test';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('unified settings only lists rules and file rules apply to live and completed activity', async ({ page }) => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'ui');
  const rulesDir = join(dataDir, 'tool-rendering');
  const npmPath = join(rulesDir, 'npm.json');
  const npm = { id: 'npm', match: 'shell', target: 'npm', icon: '💡', headline: 'Checking {command}', input: 'text', output: 'text' };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const settings = () => page.getByRole('button', { name: 'Settings', exact: true });
    await settings().click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(dialog.getByRole('tab')).toHaveText(['General', 'Hooks', 'MCP', 'Tool rendering']);
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    const list = dialog.getByRole('list', { name: 'Tool rendering rules' });
    const npmRule = list.locator(':scope > li > span:nth-child(2)').filter({ hasText: /^npm$/ });
    await expect(npmRule).toHaveCount(0);
    await expect(list).toContainText('Git status and diff');
    await expect(list.locator('[data-tool-icon="node"] svg')).toBeVisible();
    await expect(list.locator('[data-tool-icon="npm"] svg')).toBeVisible();
    await expect(dialog.getByRole('button', { name: /New rule|Save|Delete rule/ })).toHaveCount(0);
    await expect(list.locator('input, select, button, textarea')).toHaveCount(0);
    await mkdir(rulesDir, { recursive: true });
    await writeFile(npmPath, JSON.stringify(npm));
    await expect(npmRule).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    fixture.codex.addProgressCommand('npm test');
    await expect(page.locator('.live-work-preview')).toContainText('Checking npm test');
    await expect(page.locator('.live-work-preview [data-tool-icon="custom"]')).toHaveText('💡');
    // Editors may replace the file instead of writing it in place.
    const temporary = npmPath + '.tmp';
    await writeFile(temporary, JSON.stringify({ ...npm, headline: 'Testing {command}', icon: '🧪' }));
    await rename(temporary, npmPath);
    await expect(page.locator('.live-work-preview')).toContainText('Testing npm test');
    await expect(page.locator('.live-work-preview [data-tool-icon="custom"]')).toHaveText('🧪');
    fixture.releaseTools();
    await page.getByRole('button', { name: /^Worked/ }).click();
    const details = page.locator('.work-log-details');
    await expect(details).toContainText('Testing npm test');
    await expect(details.locator('[data-tool-icon="custom"]')).toHaveText('🧪');
    await writeFile(npmPath, JSON.stringify({ ...npm, headline: 'Reviewing {command}' }));
    await expect(details).toContainText('Reviewing npm test');
    await rm(rulesDir, { recursive: true });
    await expect(details).not.toContainText('Reviewing npm test');
    await expect(details).toContainText('npm test');
    await expect(details.locator('[data-tool-icon="custom"]')).toHaveCount(0);
    await expect(details.locator('[data-tool-icon="npm"]')).toBeVisible();
    await settings().click();
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    await expect(npmRule).toHaveCount(0);
  } finally {
    fixture.releaseTools(); await page.close(); await app.close(); await fixture.close();
  }
});
