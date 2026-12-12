import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('a shell tool discloses its command, output, status, and copy controls', async ({ page }) => {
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
    const shell = row.locator('.codex-shell-card');
    await expect(shell).toBeHidden();
    await row.locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    await expect(shell).toBeVisible();
    await expect(shell.locator('.tool-arguments')).toHaveText('read hello.txt');
    await expect(shell.getByRole('region', { name: 'Command output' })).toHaveText('fixture tool output');
    await expect(shell.getByText('Success', { exact: true })).toBeVisible();

    await shell.getByRole('button', { name: 'Copy command', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', 'read hello.txt');
    await shell.getByRole('button', { name: 'Copy command output' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', 'fixture tool output\n');
    await row.locator(':scope > summary').click();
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
    expect(size.textHeight).toBeGreaterThan(size.viewportHeight);
  } finally {
    await app.close();
    await fixture.close();
  }
});
