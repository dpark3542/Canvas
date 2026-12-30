import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, testPng } from './fixture.ts';
import { newUnsortedChat } from './browser-helpers.ts';

test('assistant embeds images outside the chat cwd using absolute and relative paths', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'image-ui'), dev: true, codex: fixture.codex });
  try {
    const outside = join(fixture.otherCwd, 'external diagram.png');
    await writeFile(outside, testPng);
    const generatedDir = join(fixture.otherCwd, '.codex', 'generated_images');
    await mkdir(generatedDir, { recursive: true });
    const generated = join(generatedDir, 'generated.png');
    await writeFile(generated, testPng);
    const extensionless = join(fixture.otherCwd, 'image-without-extension');
    await writeFile(extensionless, testPng);
    const svg = join(fixture.otherCwd, 'vector.svg');
    await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="10" fill="red"/></svg>');
    const markdownPath = (path: string) => encodeURI(path.replaceAll('\\', '/'));
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill([
      `![Absolute image](${markdownPath(outside)})`,
      `![Relative image](${markdownPath(relative(fixture.cwd, outside))})`,
      `![Image with spaces](<${outside.replaceAll('\\', '/')}>)`,
      `![Generated image](${markdownPath(generated)})`,
      `![Extensionless image](${markdownPath(extensionless)})`,
      `![File URL image](${pathToFileURL(outside).href})`,
      `![Vector image](${markdownPath(svg)})`,
    ].join('\n\n'));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const assistant = page.getByRole('article', { name: 'Codex message' }).last();
    const verify = async () => {
      for (const name of ['Absolute image', 'Relative image', 'Image with spaces', 'Generated image', 'Extensionless image', 'File URL image', 'Vector image']) {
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

test('image embed failures explain the reason without rendering blocked sources', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'image-errors'), dev: true, codex: fixture.codex });
  try {
    let httpRequested = false;
    await page.route('http://example.test/insecure.png', route => {
      httpRequested = true;
      return route.abort();
    });
    await page.route('https://example.test/not-an-image', route => route.fulfill({
      contentType: 'text/html', body: '<html><title>Not an image</title></html>',
    }));
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const data = 'data:image/png;base64,' + testPng.toString('base64');
    await prompt.fill([
      `![Image blocked](${data})`,
      '![Insecure image](http://example.test/insecure.png)',
      '![Unsupported source](ftp://example.test/diagram.svg)',
      '![Missing file](./missing.png)',
      '![Not a direct link](https://example.test/not-an-image)',
      '![Incomplete](./unfinished',
    ].join('\n\n'));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const assistant = page.getByRole('article', { name: 'Codex message' }).last();
    for (const reason of [
      'Data URLs, including base64 images, aren’t supported.',
      'HTTP images aren’t supported.',
      'Image source isn’t supported.',
      'Image file could not be loaded.',
      'HTTPS image could not be loaded.',
      'Incomplete image link.',
    ]) await expect(assistant.getByText(reason, { exact: false })).toBeVisible();
    await expect(assistant.locator('img[src^="data:"], img[src^="http:"], img[src*="diagram.svg"]')).toHaveCount(0);
    expect(await assistant.innerHTML()).not.toContain(data);
    expect(httpRequested).toBe(false);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('final reply starts complete image loads during streaming and displays the normal box until loaded', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'image-loading'), dev: true, codex: fixture.codex });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requested: string[] = [];
  try {
    await writeFile(join(fixture.cwd, 'slow.png'), testPng);
    await writeFile(join(fixture.cwd, 'second.png'), testPng);
    await page.route('**/api/chat-image?*', async route => {
      const name = new URL(route.request().url()).searchParams.get('path')!;
      requested.push(name);
      if (name === './slow.png') await gate;
      await route.continue();
    });
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('stream-image-fixture');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const answer = page.locator('article.assistant').last();
    const slow = answer.locator('.embedded-image-block[data-image-label="Delayed image"]');
    await expect(slow).toBeVisible();
    await expect(slow.getByRole('status')).toHaveText('Loading image…');
    expect((await slow.boundingBox())!.height).toBeGreaterThanOrEqual(100);
    await expect.poll(() => requested).toEqual(['./slow.png']);
    expect(app.agent.view.transcript.busy).toBe(true);
    // The incomplete second reference is not fetched, nor is commentary.
    expect(requested).not.toContain('./second');
    expect(requested).not.toContain('./commentary.png');
    release();
    await expect(slow).toHaveAttribute('data-image-state', 'loaded');
    await expect(slow.getByRole('status')).toHaveCount(0);
    await expect.poll(() => slow.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(app.agent.view.transcript.busy).toBe(true);
    fixture.codex.extendHeldMessage('.png)');
    await expect(answer.getByRole('img', { name: 'Second image' })).toBeVisible();
    await expect.poll(() => requested).toEqual(['./slow.png', './second.png']);
    fixture.releaseThoughts();
    await expect.poll(() => app.agent.view.transcript.busy).toBe(false);
    await expect(answer.getByRole('img', { name: 'Delayed image' })).toBeVisible();
    expect(requested).toEqual(['./slow.png', './second.png']);
  } finally {
    release(); fixture.releaseThoughts(); await page.close(); await app.close(); await fixture.close();
  }
});


test('phase-less replies render each unfinished image stage without raw Markdown or premature requests', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'image-unphased'), dev: true, codex: fixture.codex });
  const requested: string[] = [];
  try {
    await writeFile(join(fixture.cwd, 'plot(1).png'), testPng);
    await page.route('**/api/chat-image?*', route => {
      requested.push(new URL(route.request().url()).searchParams.get('path')!);
      return route.continue();
    });
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('stream-image-unphased-fixture');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const answer = page.locator('article.assistant').last();
    const image = answer.locator('.embedded-image-block[data-image-label="Phase-less image"]');
    const pending = async () => {
      await expect(image.getByRole('status')).toHaveText('Loading image…');
      await expect(image.locator('img')).toHaveCount(0);
      await expect(answer).not.toContainText('![Phase-less image]');
      expect(requested).toEqual([]);
      expect(app.agent.view.transcript.busy).toBe(true);
    };
    await pending();
    await image.evaluate(el => { el.setAttribute('data-test-original-box', 'true'); });
    for (const delta of ['(', './plot(', '1)', '.png']) {
      fixture.codex.extendHeldMessage(delta);
      // Keep each intermediate chunk on screen rather than coalescing
      // all four updates before React gets a chance to commit it.
      await page.waitForTimeout(100);
      await pending();
    }
    fixture.codex.extendHeldMessage(')');
    await expect(image).toHaveAttribute('data-image-state', 'loaded');
    await expect(image).toHaveAttribute('data-test-original-box', 'true');
    await expect.poll(() => requested).toEqual(['./plot(1).png']);
    expect(app.agent.view.transcript.busy).toBe(true);
    fixture.releaseThoughts();
    await expect.poll(() => app.agent.view.transcript.busy).toBe(false);
    await expect(image).toHaveAttribute('data-image-state', 'loaded');
    expect(requested).toEqual(['./plot(1).png']);
  } finally {
    fixture.releaseThoughts(); await page.close(); await app.close(); await fixture.close();
  }
});
