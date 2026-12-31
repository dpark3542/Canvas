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
    for (const property of ['border-top-width']) {
      expect(await diagram.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property))
        .toEqual(await code.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property));
    }
    await expect(diagram.getByRole('button', { name: 'Expand Mermaid diagram' })).toHaveCSS('opacity', '0');
    await diagram.hover();
    await expect(diagram.getByRole('button', { name: 'Expand Mermaid diagram' })).toHaveCSS('opacity', '1');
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

test('fullscreen always fits and centers complete wide and tall drawings, including after zoom and resize', async ({ page }) => {
  await page.setViewportSize({ width: 1631, height: 938 });
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, dev: true, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const labels = ['Electron debug service', 'Python recorder', 'Compile with flags', 'Instrument executable', 'Native execution', 'LLDB capture', 'Mutation log', 'C++ history indexer', 'TypeScript replay', 'Variable inspector'];
    const wide = [
      'flowchart LR',
      'A["Electron debug service"] -->|"debugRecord request / config + launch"| B["Today: Python recorder"]',
      'B -->|"source + flags"| C["Today: Python transforms"]',
      'C -->|"executable + stdin"| D["Today: LLDB capture"]',
      'D -->|"trace + mutation log"| E["C++ history indexer"]',
      'A -. "native recorder launch" .-> F["Eventually: C++ recorder"]',
      'F -->|"instrumented source + runtime"| G["Eventually: native execution"]',
      'G -->|"executed writes + records"| E',
      'E -->|"mutation log + event timeline"| H["TypeScript replay"]',
    ].join('\n');
    const tall = 'flowchart TD\n' + labels.map((label, i) => `M${i}["${label}"]`).join(' --> ');
    const fence = (chart: string) => ['```mermaid', chart, '```'].join('\n');
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Wide and tall diagrams.\n\n' + fence(wide) + '\n\n' + fence(tall));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const frames = page.getByRole('article', { name: 'Codex message' }).last().locator('[data-streamdown="mermaid-block"]');
    for (let i = 0; i < 2; i++) {
      const frame = frames.nth(i);
      await expect(frame.getByRole('img', { name: 'Mermaid chart' }).locator('svg')).toBeVisible();
      // Opening after an intentional inline zoom must reset to a fitted view.
      await frame.getByRole('button', { name: 'Zoom in' }).click();
      await frame.getByRole('button', { name: 'Zoom in' }).click();
      await frame.getByRole('button', { name: 'Expand Mermaid diagram' }).click();
      const overlay = page.getByRole('dialog', { name: 'Expanded Mermaid diagram' });
      await expect(overlay).toHaveCSS('opacity', '1');
      const stage = overlay.locator('[data-visual-stage]');
      const measures = () => stage.evaluate(el => {
        const svg = el.querySelector('svg')!, stage = el.getBoundingClientRect(), box = svg.viewBox.baseVal;
        const matrix = svg.getScreenCTM()!;
        const corners = [new DOMPoint(box.x, box.y), new DOMPoint(box.x + box.width, box.y + box.height)].map(p => p.matrixTransform(matrix));
        const [a, b] = corners;
        const width = b.x - a.x, height = b.y - a.y;
        const expected = Math.min(stage.width / box.width, stage.height / box.height);
        return {
          fitted: Math.abs(width / box.width - expected) < .005 && Math.abs(height / box.height - expected) < .005,
          contained: a.x >= stage.x - 1 && a.y >= stage.y - 1 && b.x <= stage.right + 1 && b.y <= stage.bottom + 1,
          centered: Math.abs((a.x + b.x) / 2 - (stage.x + stage.right) / 2) < 2 && Math.abs((a.y + b.y) / 2 - (stage.y + stage.bottom) / 2) < 2,
        };
      });
      await expect.poll(measures).toEqual({ fitted: true, contained: true, centered: true });
      expect((await stage.boundingBox())!.height).toBeGreaterThan(page.viewportSize()!.height * .75);
      if (process.env.CANVAS_BOX_SCREENSHOTS) {
        await page.mouse.move(5, 5);
        await page.screenshot({ path: join(process.env.CANVAS_BOX_SCREENSHOTS, i === 0 ? 'fullscreen-wide-diagram.png' : 'fullscreen-tall-diagram.png') });
      }
      await overlay.getByRole('button', { name: 'Zoom in' }).click();
      await overlay.getByRole('button', { name: 'Reset zoom and pan' }).click();
      await expect.poll(measures).toEqual({ fitted: true, contained: true, centered: true });
      for (const size of [{ width: 390, height: 740 }, { width: 1100, height: 650 }, { width: 1631, height: 938 }]) {
        await page.setViewportSize(size);
        await expect.poll(measures).toEqual({ fitted: true, contained: true, centered: true });
      }
      await page.keyboard.press('Escape');
      await expect(overlay).toHaveCount(0);
    }
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('Mermaid renders HTML labels and multiple native diagram types', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, dev: true, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const sources = [
      'flowchart LR\nA["Read & write<br>State&nbsp;changes"] --> B["<b>Output</b>"]',
      'flowchart TD\nA["`**Bold** & text\nnewline`"] --> B[Done]',
      'sequenceDiagram\nAlice->>Bob: Hello<br/>World',
      'classDiagram\nclass Box {\n  +int value\n}',
      'stateDiagram-v2\n[*] --> Working\nWorking --> [*]',
      'gantt\ntitle Plan\ndateFormat YYYY-MM-DD\nsection Build\nWork :2026-12-24, 1d',
      'pie title Results\n"Pass": 3\n"Fail": 1',
      'erDiagram\nCUSTOMER ||--o{ ORDER : places',
      'journey\ntitle Journey\nsection Work\nBuild: 5: Me',
      'mindmap\n  root((Topic))\n    Child',
      'gitGraph\n commit\n branch feature\n checkout feature\n commit',
    ];
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Diagrams.\n\n' + sources.map(source => ['```mermaid', source, '```'].join('\n')).join('\n\n'));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const frames = page.getByRole('article', { name: 'Codex message' }).last().locator('[data-streamdown="mermaid-block"]');
    await expect(frames).toHaveCount(sources.length);
    for (let i = 0; i < sources.length; i++) {
      const svg = frames.nth(i).getByRole('img', { name: 'Mermaid chart' }).locator('svg');
      await expect(svg, sources[i]).toBeVisible({timeout: 10000});
      expect(await svg.evaluate((node: SVGSVGElement) => node.viewBox.baseVal.width)).toBeGreaterThan(0);
    }
    const label = frames.first().locator('svg foreignObject').filter({ hasText: 'Read & write' });
    await expect(label).toContainText(/State\s+changes/);
    await expect(label.locator('br')).toHaveCount(1);
    await page.reload();
    const restored = page.getByRole('article', { name: 'Codex message' }).last().locator('[data-streamdown="mermaid-block"]');
    await expect(restored.locator('.mermaid-drawing > svg[viewBox]')).toHaveCount(sources.length);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
