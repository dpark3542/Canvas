import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('a shell tool discloses its command, output, and copy controls without a status badge', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'tool-cards'), dev: true, codex: fixture.codex });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText(text: string) { document.body.dataset.copiedToolText = text; return Promise.resolve(); }
      } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('use-tool');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(page.getByText('Fixture reply: use-tool')).toBeVisible();
    await page.getByTitle('Show activity').click();

    const row = page.locator('details.codex-tool-row').filter({ hasText: 'read hello.txt' });
    const shell = row.locator('.tool-detail-card');
    await expect(shell).toBeHidden();
    await row.locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    await expect(shell).toBeVisible();
    await expect(shell.locator('.tool-arguments')).toHaveText('read hello.txt');
    await expect(shell.getByRole('region', { name: 'Command output' })).toHaveText('fixture tool output');
    await expect(shell.getByText('Success', { exact: true })).toHaveCount(0);

    await shell.getByRole('button', { name: 'Copy command', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', 'read hello.txt');
    await shell.getByRole('button', { name: 'Copy command output' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', 'fixture tool output\n');
    await page.getByRole('button', { name: 'Close expanded view' }).click();
    await expect(shell).toBeHidden();
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('expanded shell output wraps long tokens without widening the card', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 780 });
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'tool-wrap'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('long-shell-output');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(page.getByText('Fixture reply: long-shell-output')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const row = page.locator('details.codex-tool-row').filter({ hasText: 'print long log' });
    await row.locator(':scope > summary').click();
    const output = row.getByRole('region', { name: 'Command output' });
    await expect(output.locator('pre')).toHaveCSS('white-space', 'pre-wrap');
    expect(await output.textContent()).toBe('first line\n    indented: TOKEN' + 'x'.repeat(1400) + '\nlast line\n');
    const size = await output.evaluate(node => ({
      viewportWidth: node.clientWidth, textWidth: node.scrollWidth,
      viewportHeight: node.clientHeight, textHeight: node.scrollHeight,
    }));
    expect(size.textWidth).toBeLessThanOrEqual(size.viewportWidth + 1);
    expect(size.textHeight).toBeLessThanOrEqual(size.viewportHeight + 1);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('shell, search, and MCP share one tool detail layout without losing payloads', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'tool-parity'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('tool-card-parity');
    await prompt.press('Enter');
    await expect(page.getByText('All fixture tools completed.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.work-log-details');
    await expect(rows.locator('.tool-cluster')).toHaveCount(0);
    await expect(rows.locator(':scope > .activity-item')).toHaveCount(3);
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    for (const [name, input, expectedOutput] of [
      ['Checked Git status', 'Command', 'Shell result'],
      ['Example search', 'Arguments', 'Search result'],
      ['Lookup', 'Arguments', 'MCP result'],
    ]) {
      const row = page.locator('.codex-tool-row > summary').filter({ hasText: name });
      await row.click();
      const card = overlay.locator('.tool-detail-card');
      await expect(card.locator('.tool-section-label')).toHaveText([input, 'Output']);
      await expect(card.getByRole('region')).toContainText(expectedOutput);
      await expect(card.getByText('Result details', { exact: true })).toHaveCount(0);
      await expect(card.getByText('Success', { exact: true })).toHaveCount(0);
      await expect(overlay.locator(':scope > summary > .tool-symbol')).toHaveCount(1);
      await overlay.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(overlay).toHaveCount(0);
    }
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('native file edits show a unified diff per file without duplicating the raw record', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'file-diff'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('file-diff-card');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture edits complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    await page.locator('.codex-tool-row > summary').filter({ hasText: 'Edited' }).click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    const diff = overlay.getByRole('region', { name: 'File changes' });
    await expect(diff.locator('.tool-file-path')).toHaveText(['src/diagram.ts', 'docs/new.md', 'docs/old.md']);
    await expect(diff.locator('[data-diff-line="added"]')).toHaveText(['+export const radius = 8;', '+# New document']);
    await expect(diff.locator('[data-diff-line="removed"]')).toHaveText(['-export const radius = 6;', '-# Old document']);
    await expect(diff.locator('[data-diff-line="meta"]')).toHaveText('@@ -1,2 +1,2 @@');
    await expect(diff.locator('pre').first()).toHaveCSS('overflow-y', 'visible');
    await expect(overlay.getByText('Arguments', { exact: true })).toHaveCount(0);
    await expect(overlay.getByText('Result details', { exact: true })).toHaveCount(0);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
