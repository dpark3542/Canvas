import { test, expect } from '@playwright/test';
import { newUnsortedChat } from './browser-helpers.ts';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, testPng } from './fixture.ts';
import { testWebM } from './video.ts';

test('assistant can embed a playable, seekable local video', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'video-ui'), dev: true, codex: fixture.codex });
  try {
    await writeFile(join(fixture.cwd, 'demo clip.webm'), testWebM);
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled();
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('![Video preview](./demo%20clip.webm)');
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
    await expect(assistant.locator('iframe')).toHaveCount(0);
    await expect(page.getByRole('article', { name: 'You message' }).last().locator('video')).toHaveCount(0);
    await page.reload();
    await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).duration)).toBe(2);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('assistant embeds direct HTTPS images and videos without a referrer or an iframe', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'remote-media-ui'), dev: true, codex: fixture.codex });
  const host = 'https://assets.example.invalid';
  const imageUrl = host + '/test.png?v=1';
  const videoUrl = host + '/test.webm?v=2';
  const requests: string[] = [];
  const referrers: string[] = [];
  try {
    await page.route('**/assets.example.invalid/**', async route => {
      const request = route.request();
      requests.push(request.url());
      const referrer = request.headers().referer;
      if (referrer) referrers.push(referrer);
      if (request.url() === imageUrl) return route.fulfill({ body: testPng, contentType: 'image/png' });
      if (request.url() === videoUrl) {
        const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers().range ?? '');
        const start = range ? Number(range[1]) : 0;
        const end = range?.[2] ? Math.min(Number(range[2]), testWebM.length - 1) : testWebM.length - 1;
        return route.fulfill({
          status: range ? 206 : 200, contentType: 'video/webm',
          headers: { 'accept-ranges': 'bytes', ...(range ? { 'content-range': `bytes ${start}-${end}/${testWebM.length}` } : {}) },
          body: testWebM.subarray(start, end + 1),
        });
      }
      return route.abort();
    });
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill([
      '![Remote image](' + imageUrl + ')',
      '![Remote video](' + videoUrl + ')',
      '![HTTP image](http://assets.example.invalid/no.png)',
      '![Credentialed image](https://user:password@assets.example.invalid/no.png)',
      '[Watch in browser](https://assets.example.invalid/watch)',
    ].join('\n\n'));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const assistant = page.getByRole('article', { name: 'Codex message' }).last();
    const image = assistant.getByRole('img', { name: 'Remote image' });
    await expect(image).toHaveAttribute('src', imageUrl);
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const video = assistant.locator('video');
    await expect(video).toHaveAttribute('src', videoUrl);
    await expect(video).toHaveAttribute('controls', '');
    await expect(video).not.toHaveAttribute('autoplay', '');
    await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).duration)).toBe(2);
    expect(await video.evaluate(el => (el as HTMLVideoElement).paused)).toBe(true);
    await expect(assistant.getByRole('link', { name: 'Watch in browser' })).toHaveAttribute('href', host + '/watch');
    await expect(assistant.locator('iframe')).toHaveCount(0);
    await expect(assistant.locator('img')).toHaveCount(1);
    expect(new Set(requests)).toEqual(new Set([imageUrl, videoUrl]));
    expect(referrers).toEqual([]);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
