import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

const reply = [
  'Here’s the build flow and the command to run it.',
  '',
  '```mermaid',
  'flowchart LR',
  '  A["Read source"] --> B["Build and validate"] --> C["Publish preview"]',
  '```',
  '',
  '```bash',
  'npm run build',
  '```',
].join('\n');

test('Mermaid shares the code-block frame and supports wheel zoom, drag and reset', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, dev: true, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(reply);
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const assistant = page.getByRole('article', { name: 'Codex message' }).last();
    const diagram = assistant.locator('[data-streamdown="mermaid-block"]');
    const code = assistant.locator('[data-streamdown="code-block"]');
    const chart = diagram.getByRole('img', { name: 'Mermaid chart' });
    await expect(chart.locator('svg')).toBeVisible();
    for (const property of ['background-color', 'border-top-color', 'border-top-width', 'border-radius']) {
      expect(await diagram.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property))
        .toEqual(await code.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property));
    }
    await expect(diagram.getByRole('button', { name: 'Bookmark diagram' })).toBeVisible();
    const viewport = diagram.getByRole('application');
    const transform = () => viewport.evaluate((el: HTMLElement) => el.style.transform);
    await expect.poll(transform).toMatch(/^translate\(0px(?:, 0px)?\) scale\(/);
    const fitted = await transform();
    await chart.hover();
    await page.mouse.wheel(0, -250);
    await expect.poll(transform).not.toBe(fitted);
    const zoomed = await transform();
    await diagram.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(transform).not.toBe(zoomed);
    await chart.hover();
    const bounds = (await chart.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 45, bounds.y + bounds.height / 2 + 20, { steps: 10 });
    await page.mouse.up();
    await expect.poll(transform).toMatch(/^translate\(45px, 20px\)/);
    await diagram.getByRole('button', { name: 'Reset zoom and pan' }).click();
    await expect.poll(transform).toBe(fitted);
  } finally {
    await app.close();
    await fixture.close();
  }
});
