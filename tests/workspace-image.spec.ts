import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, testPng } from './fixture.ts';
import { newUnsortedChat } from './browser-helpers.ts';

test('assistant embeds images outside the chat cwd using absolute and relative paths', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'image-ui'), dev: true, codex: fixture.codex });
  try {
    const outside = join(fixture.otherCwd, 'external diagram.png');
    await writeFile(outside, testPng);
    const markdownPath = (path: string) => encodeURI(path.replaceAll('\\', '/'));
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill([
      `![Absolute image](${markdownPath(outside)})`,
      `![Relative image](${markdownPath(relative(fixture.cwd, outside))})`,
    ].join('\n\n'));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const assistant = page.getByRole('article', { name: 'Codex message' }).last();
    const verify = async () => {
      for (const name of ['Absolute image', 'Relative image']) {
        const image = assistant.getByRole('img', { name });
        await expect(image).toBeVisible();
        await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      }
      await expect(assistant.locator('.image-unavailable')).toHaveCount(0);
    };
    await verify();
    await page.reload();
    await verify();
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
