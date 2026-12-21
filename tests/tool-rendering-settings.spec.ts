import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('unified settings only lists rules and file rules apply to live and completed activity', async ({ page }) => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'ui');
  await mkdir(join(dataDir, 'tool-rendering'), { recursive: true });
  await writeFile(join(dataDir, 'tool-rendering', 'npm.json'), JSON.stringify({
    id: 'npm', match: 'shell', target: 'npm', icon: '💡', headline: 'Checking {command}', input: 'text', output: 'text',
  }));
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const settings = () => page.getByRole('button', { name: 'Settings', exact: true });
    await settings().click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(dialog.getByRole('tab')).toHaveText(['General', 'Hooks', 'MCP', 'Tool rendering']);
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    const list = dialog.getByRole('list', { name: 'Tool rendering rules' });
    await expect(list).toContainText('npm');
    await expect(list).toContainText('Git status and diff');
    await expect(dialog.getByRole('button', { name: /New rule|Save|Delete rule/ })).toHaveCount(0);
    await expect(list.locator('input, select, button, textarea')).toHaveCount(0);
    await writeFile(join(dataDir, 'tool-rendering', 'node.json'), JSON.stringify({ id: 'node', match: 'shell', target: 'node', icon: 'code' }));
    await page.reload();
    await settings().click();
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    await expect(list).toContainText('node');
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
  } finally {
    fixture.releaseTools(); await page.close(); await app.close(); await fixture.close();
  }
});
