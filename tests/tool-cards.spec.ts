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
      await expect(overlay.getByRole('button', { name: 'Formatted' })).toHaveAttribute('aria-pressed', 'true');
      if (name === 'Lookup') {
        await expect(card.getByRole('button', { name: 'Copy arguments' })).toBeVisible();
        await expect(card.getByRole('button', { name: 'Copy output' })).toBeVisible();
        await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
        const rawResult = await card.getByRole('region', { name: 'Tool output' }).textContent();
        expect(JSON.parse(rawResult!)).toEqual({ content: [{ type: 'text', text: 'MCP result' }] });
      }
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
    await expect(diff.getByRole('button', { name: 'Copy diff for src/diagram.ts' })).toBeVisible();
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(diff).toHaveCount(0);
    await expect(overlay.locator('.tool-arguments')).toContainText('src/diagram.ts');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('compound shell input has one focus target and timer, and Raw copies native input and output', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'tool-group'), dev: true, codex: fixture.codex });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText(text: string) { document.body.dataset.copiedToolText = text; return Promise.resolve(); },
      } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('grouped-shell-card');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture shell group complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const group = page.locator('.codex-tool-row > summary').filter({ has: page.locator('.tool-group-stack') });
    const steps = group.locator('.tool-group-row');
    await expect(group).toHaveCount(1);
    await expect(steps.locator('.tool-hint')).toHaveText(['Searched for TODO', 'Read README.md', 'Read package.json']);
    await expect(group.locator('[data-tool-duration]:visible')).toHaveCount(1);
    await expect(group).toHaveCSS('border-top-width', '0px');
    await expect(group).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const regular = page.locator('.codex-tool-row > summary').filter({ hasText: 'config.ts' });
    const geometry = async () => {
      const bounds = await steps.evaluateAll(nodes => nodes.map(node => {
        const { x, y, height } = node.getBoundingClientRect();
        return { x, y, height };
      }));
      const single = await regular.boundingBox();
      return !!single && bounds.every((rect, index) => {
        const nextY = bounds[index + 1]?.y ?? single.y;
        return Math.abs(rect.x - single.x) < 1 && Math.abs(rect.height - single.height) < 1 &&
          Math.abs(nextY - rect.y - rect.height - 6) < 1;
      });
    };
    await expect.poll(geometry).toBe(true);
    await expect(steps.nth(1)).toHaveCSS('border-top-width', '0px');
    await expect(group.getByRole('button', { name: 'Raw' })).toBeHidden();
    await steps.nth(1).click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    const formatted = overlay.getByRole('button', { name: 'Formatted' });
    const raw = overlay.getByRole('button', { name: 'Raw', exact: true });
    await expect(formatted).toHaveAttribute('aria-pressed', 'true');
    await expect(overlay.locator('.tool-command-step')).toHaveCount(3);
    await expect(overlay.getByText('Combined output', { exact: true })).toBeVisible();
    await overlay.getByRole('button', { name: 'Copy command 2' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', 'tail -n 2 README.md');
    const output = 'src/app.ts:4:// TODO\nsetup\nrun\n{\n  "name": "fixture"\n}\n';
    await expect(overlay.getByRole('region', { name: 'Command output' })).toHaveJSProperty('textContent', output);
    await raw.click();
    await expect(raw).toHaveAttribute('aria-pressed', 'true');
    await expect(overlay.locator('.tool-command-step')).toHaveCount(0);
    const command = "/bin/zsh -lc \"rg -n TODO src | head -n 2 &&\ntail -n 2 README.md &&\nsed -n '1,3p' package.json\"";
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', command);
    await overlay.getByRole('button', { name: 'Copy command', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', command);
    await overlay.getByRole('button', { name: 'Copy command output' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', output);
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    for (const i of [0, 2]) {
      await steps.nth(i).click();
      await expect(formatted).toHaveAttribute('aria-pressed', 'true');
      await expect(overlay.locator('.tool-command-step')).toHaveCount(3);
      await overlay.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(overlay).toHaveCount(0);
      await expect.poll(geometry).toBe(true);
    }
    await regular.click();
    await expect(overlay.locator('[data-numbered-lines]')).toBeVisible();
    await raw.click();
    await expect(overlay.locator('[data-numbered-lines]')).toHaveCount(0);
    await expect(overlay.getByRole('region', { name: 'Command output' })).toHaveJSProperty('textContent', '     1\texport const count = 40;\n');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
