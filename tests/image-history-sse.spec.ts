import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { noisyPng } from './image.ts';

test('large initial image history is warmed and opens without reconnecting', async ({ page }) => {
  const fixture = await createFixture();
  const images = Array.from({ length: 4 }, () => noisyPng(1000));
  const old = fixture.codex.seedHistory(fixture.cwd, 1);
  const target = fixture.codex.seedInitialImages(fixture.cwd, images.map(image => 'data:image/png;base64,' + image.toString('base64')));
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ path: old.path });
    await expect.poll(() => app.agent.browserPreviews().some(value => value.id === target.id), { timeout: 20_000 }).toBe(true);
    const preview = app.agent.browserPreviews().find(value => value.id === target.id)!;
    expect(Buffer.byteLength(JSON.stringify(preview))).toBeLessThan(4096);
    await page.addInitScript(() => {
      const Original = window.EventSource;
      window.EventSource = class extends Original {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          document.documentElement.dataset.streams = String(Number(document.documentElement.dataset.streams ?? 0) + 1);
          this.addEventListener('error', () => { document.documentElement.dataset.streamError = 'true'; });
          this.addEventListener('session-warm-cache', () => { document.documentElement.dataset.warmed = 'true'; });
          this.addEventListener('heartbeat', () => { document.documentElement.dataset.heartbeat = 'true'; });
        }
      };
    });
    await page.goto(app.url + '/#' + app.token);
    await expect(page.locator('html')).toHaveAttribute('data-warmed', 'true');
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/open', async route => { await hold; await route.continue(); });
    try {
      await page.locator(`[data-session-path="${target.path}"]`).click();
      await expect(page.getByAltText('Codex attachment')).toHaveCount(4);
      expect(app.agent.view.state?.sessionId).toBe(old.id);
    } finally { release(); }
    await expect(page.locator(`[data-session-path="${target.path}"]`)).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeEditable();
    await expect.poll(() => page.getByAltText('Codex attachment').evaluateAll(elements =>
      elements.every(el => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth === 1000))).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(app.agent.snapshot()))).toBeLessThan(4096);
    const sources = await page.getByAltText('Codex attachment').evaluateAll(elements => elements.map(el => (el as HTMLImageElement).src));
    for (let i = 0; i < sources.length; i++) {
      const response = await page.request.get(sources[i]);
      expect(response.ok()).toBe(true);
      expect(await response.body()).toEqual(images[i]);
    }
    await expect(page.locator('html')).toHaveAttribute('data-heartbeat', 'true', { timeout: 15_000 });
    await expect(page.locator('html')).toHaveAttribute('data-streams', '1');
    await expect(page.locator('html')).not.toHaveAttribute('data-stream-error', 'true');
    await expect(page.locator('.connection-warning')).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});

test('an SSE snapshot larger than the old four MiB cutoff receives later events', async ({ page }) => {
  const fixture = await createFixture();
  const old = fixture.codex.seedHistory(fixture.cwd, 1);
  const target = fixture.codex.seedLongImageLink(fixture.cwd, 'https://example.test/' + 'x'.repeat(6 * 1024 * 1024) + '.png');
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ path: old.path });
    await expect.poll(() => app.agent.browserPreviews().some(value => value.id === target.id)).toBe(true);
    await page.addInitScript(() => {
      const Original = window.EventSource;
      window.EventSource = class extends Original {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          document.documentElement.dataset.streams = String(Number(document.documentElement.dataset.streams ?? 0) + 1);
          let large = false;
          this.addEventListener('snapshot', event => {
            if ((event as MessageEvent).data.length > 4 * 1024 * 1024) {
              large = true;
              document.documentElement.dataset.largeSnapshot = 'true';
            }
          });
          this.addEventListener('heartbeat', () => {
            if (large) document.documentElement.dataset.afterLarge = 'true';
          });
          this.addEventListener('error', () => { document.documentElement.dataset.streamError = 'true'; });
        }
      };
    });
    await page.goto(app.url + '/#' + app.token);
    await page.locator(`[data-session-path="${target.path}"]`).click();
    await expect(page.locator('html')).toHaveAttribute('data-large-snapshot', 'true', { timeout: 20_000 });
    await expect(page.locator('html')).toHaveAttribute('data-after-large', 'true', { timeout: 20_000 });
    await expect(page.locator('html')).toHaveAttribute('data-streams', '1');
    await expect(page.locator('html')).not.toHaveAttribute('data-stream-error', 'true');
    await expect(page.locator('.connection-warning')).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});
