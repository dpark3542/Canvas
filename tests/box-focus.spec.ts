import { expect, test, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

const fence = (language: string, body: string) => ['```' + language, body, '```'].join('\n');
const mermaid = fence('mermaid', 'flowchart LR\n    A["Read the input"] --> B["Analyze the graph"] --> C["Check the result"]');
const tikz = fence('tikz', String.raw`\begin{tikzpicture}
  \draw[->] (-.2,0) -- (4.5,0) node[right] {$x$};
  \draw[->] (0,-.2) -- (0,3.4) node[above] {$y$};
  \draw[blue,thick,domain=0:4,samples=40] plot (\x,{0.18*\x*\x});
  \node[blue] at (3,2.6) {$y=0.18x^2$};
\end{tikzpicture}`);
const geometry = fence('jsxgraph', JSON.stringify({ sliders: [{ name:'a', min:-2, max:2, value:1 }], plots:['a*x^2'] }));
const markdown = [
  'Here are a few ways to show the same workflow.',
  mermaid,
  tikz,
  geometry,
  '| Step | Result |\n| --- | --- |\n| Verify | Passed |',
  fence('python', 'from math import sqrt\nprint(sqrt(2))'),
  '![Example image](https://example.test/sample.png)',
  '![Example video](https://example.test/sample.webm)',
  '$$x^2+y^2=1$$',
].join('\n\n');

async function open(page: Page, button: Locator, name: string) {
  await button.click();
  const overlay = page.getByRole('dialog', { name: `Expanded ${name}`, exact: true });
  await expect(overlay).toBeVisible();
  await expect(overlay).toHaveCSS('opacity', '1');
  await expect.poll(() => overlay.evaluate(el => getComputedStyle(el, '::backdrop').opacity)).toBe('1');
  const bounds = (await overlay.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(bounds.x).toBeGreaterThan(8);
  expect(bounds.y).toBeGreaterThan(8);
  expect(bounds.width).toBeLessThan(viewport.width - 16);
  expect(bounds.height).toBeLessThan(viewport.height - 16);
  return overlay;
}

test('content boxes open in a translucent focus view and close by Escape, button or backdrop', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 880 });
  const fixture = await createFixture();
  const app = await createCanvasServer({port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex});
  try {
    await page.route('https://example.test/sample.png', route => route.fulfill({contentType:'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64')}));
    // A short silent WebM. No external network or media dependency.
    await page.route('https://example.test/sample.webm', route => route.fulfill({ contentType: 'video/webm',
      body: Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIVEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggH/7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAXgAAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIjz5rzo9h00CcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QCYloA4JCwgSC6gSCagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAzc3PWY8CLY8WIjz5rzo9h00BnyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjEyMDAwMDAwMAAfQ7Z11+eBAKOkgQAAgDACAJ0BKiAAIAAARwiFhYiFhIgCAgAHkPPJwP7/q1CAo5WBACgAsQEABRCsABgAGFgv9AAIcACjlYEAUACxAQAFEKwAGAAYWC/0AAhwABxTu2uRu4+zgQC3iveBAfGCAaPwgQM=', 'base64') }));
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill(markdown);
    await prompt.press('Enter');
    const reply = page.getByRole('article', { name: 'Codex message' }).last();
    const mermaidButton = reply.getByRole('button', { name: 'Expand Mermaid diagram', exact: true });
    const diagram = await open(page, mermaidButton, 'Mermaid diagram');
    expect(await diagram.evaluate(el => getComputedStyle(el, '::backdrop').backgroundColor)).toBe('rgba(36, 43, 54, 0.72)');
    await expect(diagram.locator('[role="img"] svg')).toBeVisible();
    if (process.env.CANVAS_BOX_SCREENSHOTS) {
      await page.mouse.move(5, 5);
      await page.screenshot({ path: join(process.env.CANVAS_BOX_SCREENSHOTS, 'canvas-expanded-mermaid.png') });
    }
    await page.keyboard.press('Escape');
    await expect(diagram).toHaveCount(0);
    await expect(mermaidButton).toBeFocused();

    const tikzOverlay = await open(page, reply.getByRole('button', { name: 'Expand TikZ diagram' }), 'TikZ diagram');
    await expect(tikzOverlay.getByRole('img', { name: 'TikZ diagram' })).toBeVisible({ timeout: 15_000 });
    if (process.env.CANVAS_BOX_SCREENSHOTS) {
      await page.mouse.move(5, 5);
      await page.screenshot({ path: join(process.env.CANVAS_BOX_SCREENSHOTS, 'canvas-expanded-tikz.png') });
    }
    const folder = page.getByRole('button', { name: 'Unsorted', exact: true });
    const folderBounds = (await folder.boundingBox())!;
    await page.mouse.click(folderBounds.x + 24, folderBounds.y + 9);
    await expect(tikzOverlay).toHaveCount(0);
    await expect(folder).toHaveAttribute('aria-expanded', 'true');

    const graph = reply.locator('.jsxgraph-diagram');
    await graph.getByRole('slider', { name: 'a' }).press('Home');
    const graphOverlay = await open(page, graph.getByRole('button', { name: 'Expand JSXGraph diagram' }), 'JSXGraph diagram');
    await expect(graphOverlay.locator('output')).toHaveText('-2');
    await graphOverlay.getByRole('slider', { name: 'a' }).press('End');
    await graphOverlay.getByRole('button', { name: 'Close expanded view' }).click();
    await expect(graphOverlay).toHaveCount(0);
    await expect(graph.locator('output')).toHaveText('2');

    for (const kind of ['table', 'image', 'video', 'equation', 'code block']) {
      const button = reply.getByRole('button', { name: `Expand ${kind}`, exact: true });
      const box = button.locator('..');
      const code = reply.locator('[data-streamdown="code-block"]');
      for (const property of ['border-top-style', 'border-top-width', 'border-top-left-radius', 'background-color']) {
        const style = await code.evaluate((el, property) => getComputedStyle(el).getPropertyValue(property), property);
        await expect(box).toHaveCSS(property, style);
      }
      const item = await open(page, button, kind);
      if (kind === 'table') await expect(item.getByRole('table').getByText('Passed')).toBeVisible();
      if (kind === 'video') await expect(item.locator('video')).toBeVisible();
      if (kind === 'equation') await expect(item.locator('.katex')).toBeVisible();
      await item.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(item).toHaveCount(0);
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const still = await open(page, mermaidButton, 'Mermaid diagram');
    await expect(still).toHaveCSS('transition-duration', '0s');
    await page.keyboard.press('Escape');
    await expect(still).toHaveCount(0);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('a collapsed tool can open directly in focus view and return to its prior state', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 880 });
  const fixture = await createFixture();
  const app = await createCanvasServer({port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex});
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('codex-tool-activity');
    await prompt.press('Enter');
    await page.getByTitle('Show activity').click();
    const tool = page.locator('.tool-block').filter({ hasText: 'npm test' });
    const button = tool.getByRole('button', { name: 'Expand tool call' });
    await expect(tool).not.toHaveAttribute('open', '');
    const overlay = await open(page, button, 'tool call');
    await expect(overlay.getByText('Fixture shell output')).toBeVisible();
    await expect(overlay.getByText('Success')).toBeInViewport();
    if (process.env.CANVAS_BOX_SCREENSHOTS) {
      await page.mouse.move(5, 5);
      await page.screenshot({ path: join(process.env.CANVAS_BOX_SCREENSHOTS, 'canvas-expanded-tool.png') });
    }
    await overlay.getByRole('button', { name: 'Close expanded view' }).click();
    await expect(overlay).toHaveCount(0);
    await expect(tool).not.toHaveAttribute('open', '');
    await expect(button).toBeFocused();
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
