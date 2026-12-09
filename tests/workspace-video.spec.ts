import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { testWebM } from './video.ts';

test('assistant can embed a playable, seekable local video but not remote videos', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'video-ui'), dev: true, codex: fixture.codex });
  try {
    await writeFile(join(fixture.cwd, 'demo clip.webm'), testWebM);
    const remoteRequests: string[] = [];
    page.on('request', request => { if (request.url().includes('example.invalid')) remoteRequests.push(request.url()); });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.getByRole('textbox', { name: 'Working directory' }).fill(fixture.cwd);
    await page.getByRole('button', { name: 'Create chat' }).click();
    await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled();
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('![Video preview](./demo%20clip.webm)\n\n![Remote video](https://example.invalid/demo.webm)');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const assistant = page.getByRole('article', { name: 'Codex message' }).last();
    const video = assistant.locator('video');
    await expect(video).toBeVisible();
    await expect(video).toHaveAttribute('aria-label', 'Video preview');
    await expect(video).toHaveAttribute('controls', '');
    await expect(video).not.toHaveAttribute('autoplay', '');
    await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).duration)).toBe(2);
    expect(await video.evaluate(el => (el as HTMLVideoElement).paused)).toBe(true);
    await video.evaluate(el => { (el as HTMLVideoElement).currentTime = 1.5; });
    await expect.poll(() => video.evaluate(el => { const clip = el as HTMLVideoElement; return !clip.seeking && clip.currentTime; })).toBe(1.5);
    await expect(assistant.getByText('Remote video')).toBeVisible();
    await expect(assistant.locator('iframe')).toHaveCount(0);
    await expect(page.getByRole('article', { name: 'You message' }).last().locator('video')).toHaveCount(0);
    expect(remoteRequests).toEqual([]);
    await page.reload();
    await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).duration)).toBe(2);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
