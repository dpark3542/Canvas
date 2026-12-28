import { test, expect } from '@playwright/test';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('local icons update across settings, live commands, and completed activity; missing files fall back', async ({ page }) => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'ui');
  const directory = join(dataDir, 'tool-rendering');
  const svgPath = join(directory, 'my logo.svg');
  const rulePath = join(directory, 'custom.json');
  const rule = { id: 'make-icon', target: 'make', match: 'shell', icons:{logo:'my logo.svg'}, script:'icon.star' };
  const svg = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="${fill}"/></svg>`;
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory,'icon.star'),"def render(ctx):\n  return {\"icon\":\"asset:logo\"}");
  await writeFile(rulePath, JSON.stringify(rule));
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const settings = page.getByRole('button', { name: 'Settings', exact: true });
    await settings.click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    // Explicitly inspect the row rather than allowing any unrelated icon.
    const make = dialog.getByRole('list', { name: 'Tool rendering rules' }).locator('li').filter({ hasText: 'make' });
    await expect(make).toHaveCount(1);
    await expect(make.locator('[data-tool-icon] svg')).toBeVisible();
    await writeFile(svgPath, svg('green'));
    const settingsIcon = make.locator('img.file-tool-icon');
    await expect(settingsIcon).toBeVisible();
    await expect.poll(() => settingsIcon.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    fixture.codex.addProgressCommand('make test');
    const previewIcon = page.locator('.live-work-preview img.file-tool-icon');
    await expect(previewIcon).toBeVisible();
    await expect.poll(() => previewIcon.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
    expect(await previewIcon.evaluate(img => [img.getBoundingClientRect().width, img.getBoundingClientRect().height])).toEqual([16, 16]);
    const oldSrc = await previewIcon.getAttribute('src');
    await writeFile(svgPath, svg('blue'));
    await expect(previewIcon).not.toHaveAttribute('src', oldSrc!);
    await expect.poll(() => previewIcon.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
    fixture.releaseTools();
    await page.getByRole('button', { name: /^Worked/ }).click();
    const details = page.locator('.work-log-details');
    const completedIcon = details.locator('img.file-tool-icon');
    await expect(completedIcon).toBeVisible();
    await expect.poll(() => completedIcon.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
    await rm(svgPath);
    await expect(completedIcon).toHaveCount(0);
    await expect(details.locator('[data-tool-icon="custom"] svg')).toBeVisible();
    const absolute = join(fixture.otherCwd, 'another icon.svg');
    await writeFile(absolute, svg('red'));
    await writeFile(rulePath, JSON.stringify({ ...rule, icons:{logo:absolute} }));
    await expect(completedIcon).toBeVisible();
    await expect.poll(() => completedIcon.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
  } finally {
    fixture.releaseTools(); await page.close(); await app.close(); await fixture.close();
  }
});
