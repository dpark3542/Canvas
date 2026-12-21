import { test, expect } from '@playwright/test';
import { createServer, request } from 'node:http';
import { pipeline } from 'node:stream';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('a silent live stream recovers settled and new turns without a page refresh', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  let streams = 0, stall = false;
  // Keep the first browser-facing HTTP response open while dropping its live
  // events. Every command still travels normally to the same app process.
  const proxy = createServer((req, res) => {
    const live = req.url === '/api/events' ? ++streams : 0;
    const headers = { ...req.headers, host: new URL(app.url).host };
    if (headers.origin !== undefined) headers.origin = app.url;
    const upstream = request(app.url, { method: req.method, path: req.url, headers }, response => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      if (live === 1) {
        response.on('data', chunk => { if (!stall) res.write(chunk); });
        response.on('end', () => res.end());
        response.on('error', () => res.destroy());
      } else pipeline(response, res, () => {});
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    await page.clock.install();
    const address = proxy.address() as { port: number };
    await page.goto(`http://127.0.0.1:${address.port}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const working = page.locator('.work-log[data-work-state="working"]');
    await prompt.fill('thinking-live');
    await prompt.press('Enter');
    await expect(working).toBeVisible();
    expect(streams).toBe(1);

    stall = true;
    await page.getByRole('button', { name: 'Interrupt generation' }).click();
    await expect.poll(() => app.agent.snapshot().transcript.busy).toBe(false);
    await expect(working).toBeVisible();
    await prompt.fill('sent during stalled stream');
    await prompt.press('Enter');
    const reply = 'Fixture reply: sent during stalled stream';
    await expect.poll(() => fixture.requests.filter(request => request.method === 'turn/start').length).toBe(2);
    await expect(page.getByText(reply, { exact: true })).toHaveCount(0);
    await expect(prompt).toHaveValue('');
    await prompt.fill('unsent draft survives');

    const navigations: string[] = [];
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
    await page.clock.fastForward(35_000);
    await expect(page.getByText(reply, { exact: true })).toBeVisible();
    await expect(working).toHaveCount(0);
    await expect(prompt).toHaveValue('unsent draft survives');
    expect(streams).toBe(2);
    expect(navigations).toEqual([]);
  } finally {
    const closing = new Promise<void>(resolve => proxy.close(() => resolve()));
    proxy.closeAllConnections();
    await closing;
    await app.close();
    await fixture.close();
  }
});

test('disconnect countdown drives real retries without moving the chat or sending its draft', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  let streams = 0;
  let activeStream: import('node:http').ServerResponse | undefined;
  let rejectNext = false;
  let expired = false;
  const proxy = createServer((req, res) => {
    if (req.url === '/api/events') {
      streams++;
      if (expired || rejectNext) {
        rejectNext = false;
        res.writeHead(expired ? 401 : 503).end();
        return;
      }
      activeStream = res;
    }
    if (expired && req.url === '/api/bootstrap' && req.method === 'HEAD') {
      res.writeHead(401).end();
      return;
    }
    const headers = { ...req.headers, host: new URL(app.url).host };
    if (headers.origin !== undefined) headers.origin = app.url;
    const upstream = request(app.url, { method: req.method, path: req.url, headers }, response => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      pipeline(response, res, () => {});
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    await page.setViewportSize({ width: 390, height: 640 });
    await page.clock.install();
    const address = proxy.address() as { port: number };
    await page.goto(`http://127.0.0.1:${address.port}/#${app.token}`);
    const draft = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const send = page.getByRole('button', { name: 'Send prompt' });
    const warning = page.locator('.connection-warning');
    const conversation = page.locator('.conversation');
    await draft.fill('a draft stays editable');
    await expect(send).toBeEnabled();
    const before = await conversation.boundingBox();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    rejectNext = true;
    activeStream!.destroy();
    await expect(warning).toContainText('Retrying in 2s');
    await expect(send).toBeDisabled();
    expect(await conversation.boundingBox()).toEqual(before);
    expect((await warning.boundingBox())!.x + (await warning.boundingBox())!.width).toBeLessThanOrEqual(390);
    await draft.fill('not sent automatically');
    await page.clock.runFor(1250);
    await expect(warning).toContainText('Retrying in 0s');
    expect(streams).toBe(1);
    await page.clock.runFor(800);
    await expect(warning).toContainText(/Retrying in [34]s/);
    expect(streams).toBe(2);
    await page.clock.runFor(4100);
    await expect(warning).toHaveCount(0);
    expect(streams).toBe(3);
    await expect(send).toBeEnabled();
    await expect(draft).toHaveValue('not sent automatically');
    expect(fixture.requests.some(request => request.method === 'turn/start')).toBe(false);

    expired = true;
    activeStream!.destroy();
    await expect(warning).toContainText('Retrying in 2s');
    await page.clock.runFor(2100);
    await expect(warning).toContainText('Open a new launch URL');
    await page.clock.runFor(20_000);
    expect(streams).toBe(4);
    await expect(send).toBeDisabled();
  } finally {
    await page.close();
    const closing = new Promise<void>(resolve => proxy.close(() => resolve()));
    proxy.closeAllConnections();
    await closing;
    await app.close();
    await fixture.close();
  }
});
