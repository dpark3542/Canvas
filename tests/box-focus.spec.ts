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
  const gutter = Math.min(24, Math.max(12, viewport.width * .02));
  expect(Math.abs(bounds.width - Math.min(1600, viewport.width - 2 * gutter))).toBeLessThan(1);
  expect(Math.abs(bounds.height - (viewport.height - 2 * gutter))).toBeLessThan(1);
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
    await expect(tikzOverlay.getByRole('img', { name: 'TikZ diagram' })).toHaveCSS('object-fit', 'contain');
    expect((await tikzOverlay.getByRole('img', { name: 'TikZ diagram' }).boundingBox())!.height).toBeGreaterThan(660);
    if (process.env.CANVAS_BOX_SCREENSHOTS) {
      await page.mouse.move(5, 5);
      await page.screenshot({ path: join(process.env.CANVAS_BOX_SCREENSHOTS, 'canvas-expanded-tikz.png') });
    }
    const folder = page.getByRole('button', { name: 'Unsorted', exact: true });
    // The fixed-size overlay now covers the sidebar row. Click the actual gutter.
    await page.mouse.click(4, 4);
    await expect(tikzOverlay).toHaveCount(0);
    await expect(folder).toHaveAttribute('aria-expanded', 'true');

    const graph = reply.locator('.jsxgraph-diagram');
    await graph.getByRole('slider', { name: 'a' }).press('Home');
    const graphOverlay = await open(page, graph.getByRole('button', { name: 'Expand JSXGraph diagram' }), 'JSXGraph diagram');
    await expect(graphOverlay.locator('output')).toHaveText('-2');
    const board = graphOverlay.locator('.jsxgraph-board');
    expect((await board.boundingBox())!.height).toBeGreaterThan(620);
    await expect.poll(async () => {
      const svg = await board.locator('svg').first().boundingBox(), area = await board.boundingBox();
      return !!svg && !!area && Math.abs(svg.width - area.width) <= 1 && Math.abs(svg.height - area.height) <= 1;
    }).toBe(true);
    await graphOverlay.getByRole('slider', { name: 'a' }).press('End');
    await graphOverlay.getByRole('button', { name: 'Close expanded view' }).click();
    await expect(graphOverlay).toHaveCount(0);
    await expect(graph.locator('output')).toHaveText('2');

    for (const kind of ['table', 'image', 'video', 'code block']) {
      const button = reply.getByRole('button', { name: `Expand ${kind}`, exact: true });
      const box = button.locator('..');
      const code = reply.locator('[data-streamdown="code-block"]');
      for (const property of ['border-top-style', 'border-top-width', 'border-top-left-radius', 'background-color']) {
        const style = await code.evaluate((el, property) => getComputedStyle(el).getPropertyValue(property), property);
        await expect(box).toHaveCSS(property, style);
      }
      const item = await open(page, button, kind);
      if (kind === 'table') await expect(item.getByRole('table').getByText('Passed')).toBeVisible();
      if (kind === 'image' || kind === 'video') {
        const media = item.locator(kind === 'image' ? 'img' : 'video');
        await expect(media).toBeVisible();
        await expect(media).toHaveCSS('object-fit', 'contain');
        const rect = (await media.boundingBox())!, shell = (await item.boundingBox())!;
        expect(rect.height).toBeGreaterThan(shell.height * .85);
        expect(rect.x).toBeGreaterThan(shell.x);
        expect(rect.x + rect.width).toBeLessThan(shell.x + shell.width);
        expect(rect.y).toBeGreaterThan(shell.y + 30);
        expect(rect.y + rect.height).toBeLessThan(shell.y + shell.height);
      }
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
    const row = tool.locator(':scope > summary');
    await expect(tool.getByRole('button', { name: 'Expand tool call' })).toHaveCount(0);
    await expect(row).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(tool).not.toHaveAttribute('open', '');
    const overlay = await open(page, row, 'tool call');
    await expect(overlay.getByText('Fixture shell output')).toBeVisible();
    await expect(overlay.getByText('Success', { exact: true })).toHaveCount(0);
    if (process.env.CANVAS_BOX_SCREENSHOTS) {
      await page.mouse.move(5, 5);
      await page.screenshot({ path: join(process.env.CANVAS_BOX_SCREENSHOTS, 'canvas-expanded-tool.png') });
    }
    await overlay.getByRole('button', { name: 'Close expanded view' }).click();
    await expect(overlay).toHaveCount(0);
    await expect(tool).not.toHaveAttribute('open', '');
    await expect(row).toBeFocused();
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('Windows tool rows open directly at the top with one scrollbar', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 880 });
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('windows-tool-overlay');
    await prompt.press('Enter');
    await page.getByTitle('Show activity').click();
    const row = page.locator('.tool-block > summary').filter({ hasText: 'Checked Git status' });
    await expect(row).not.toContainText('cmd.exe');
    await expect(row.locator('[data-tool-icon="git"]')).toBeVisible();
    const powershell = page.locator('.tool-block > summary').filter({ hasText: 'git ls-tree -r --full-tree HEAD' });
    await expect(powershell).not.toContainText('powershell.exe');
    const headline = powershell.locator('.shell-headline');
    await expect(headline).toHaveJSProperty('textContent', 'Ran git ls-tree -r --full-tree HEAD');
    expect(await headline.evaluate(element => {
      const label = element.querySelector('.tool-label')!;
      const command = element.querySelector('.command-hint')!;
      return Math.abs(command.getBoundingClientRect().left - label.getBoundingClientRect().right);
    })).toBeLessThan(0.5);
    await expect(row.locator('.disclosure-chevron')).toHaveCount(0);
    await expect(page.getByText('Output line 1', { exact: true })).toHaveCount(0);
    await row.click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(overlay).toBeVisible();
    await expect(overlay.locator('.tool-arguments')).toHaveText('git status --short --branch');
    const output = overlay.getByRole('region', { name: 'Command output' });
    await expect(output).toContainText('Output line 140');
    expect(await overlay.evaluate(el => el.scrollTop)).toBe(0);
    expect(await overlay.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await expect.poll(async () => Math.round((await overlay.boundingBox())?.width ?? 0)).toBe(1318);
    await expect.poll(async () => Math.round((await overlay.boundingBox())?.height ?? 0)).toBe(832);
    await page.setViewportSize({ width: 390, height: 740 });
    await expect.poll(async () => Math.round((await overlay.boundingBox())?.width ?? 0)).toBe(366);
    await expect.poll(async () => Math.round((await overlay.boundingBox())?.height ?? 0)).toBe(716);
    await page.setViewportSize({ width: 1366, height: 880 });
    if (process.env.CANVAS_BOX_SCREENSHOTS) {
      await page.mouse.move(4, 4);
      await page.screenshot({ path: join(process.env.CANVAS_BOX_SCREENSHOTS, 'canvas-larger-fullscreen.png') });
    }
    expect(await output.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && getComputedStyle(el).overflowY === 'visible')).toBe(true);
    await overlay.evaluate(el => { el.scrollTop = el.scrollHeight; });
    expect(await output.locator('pre').evaluate(element => {
      const node = element.firstChild!;
      const start = node.textContent!.indexOf('Output line 140');
      const tail = document.createRange();
      tail.setStart(node, start); tail.setEnd(node, start + 'Output line 140'.length);
      return tail.getBoundingClientRect().bottom <= element.closest('[role="dialog"]')!.getBoundingClientRect().bottom;
    })).toBe(true);
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    await expect(row).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(overlay).toBeVisible();
    expect(await overlay.evaluate(el => el.scrollTop)).toBe(0);

    await output.locator('pre').evaluate(el => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 0);
      range.setEnd(el.firstChild!, 'Output line 1'.length);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
    await overlay.getByRole('button', { name: 'Annotate selected text' }).click();
    const comment = overlay.getByRole('textbox', { name: 'Comment' });
    await comment.fill('Check this line');
    await comment.press('Enter');
    await overlay.getByRole('button', { name: 'Close expanded view' }).click();
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const sent = page.getByRole('button', { name: /Output line 1.*Check this line/ });
    await expect(sent).toBeVisible();
    await page.reload();
    await sent.click();
    await expect(overlay).toBeVisible();
    await expect(overlay.getByRole('region', { name: 'Command output' })).toContainText('Output line 1');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('sent code fences preserve all opening text without treating it as a language', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const fence = '```';
    await prompt.fill(['Terminal output:', '', fence + String.raw`C:\Project>where git`, String.raw`C:\msys64\ucrt64\bin\git.exe`, fence, '',
      fence + 'javascript', 'const answer = 42;', fence, '',
      fence + '  arbitrary first line with `backticks`', 'next line', fence].join('\n'));
    await prompt.press('Enter');
    const bubble = page.getByRole('article', { name: 'You message', exact: true });
    const blocks = bubble.locator('[data-streamdown="code-block"]');
    await expect(blocks).toHaveCount(3);
    await expect(bubble.getByText('Terminal output:', { exact: true })).toHaveCSS('color', 'rgb(255, 255, 255)');
    const plain = blocks.first().locator('[data-streamdown="code-block-body"] pre');
    await expect(plain).toContainText(String.raw`C:\Project>where git`);
    await expect(plain).toContainText(String.raw`C:\msys64\ucrt64\bin\git.exe`);
    await expect(blocks.first().locator('[data-streamdown="code-block-header"]')).not.toContainText('where');
    await expect(blocks.nth(1).locator('pre')).toContainText('javascript');
    await expect(blocks.nth(1).locator('[data-streamdown="code-block-header"]')).not.toContainText('javascript');
    await expect(blocks.last().locator('pre')).toContainText('  arbitrary first line with `backticks`');
    await expect(blocks.last().locator('pre')).toContainText('next line');
    await expect(plain).toHaveCSS('color', 'rgb(38, 38, 38)');
    await expect(blocks.first()).toHaveCSS('background-color', 'rgb(250, 250, 250)');
    const reply = page.getByRole('article', { name: 'Codex message', exact: true }).last();
    const tagged = reply.locator('[data-streamdown="code-block"]').filter({ hasText: 'const answer = 42;' });
    await expect(tagged.locator('[data-streamdown="code-block-header"]')).toContainText(/javascript/i);
    const highlighted = tagged.locator('[data-streamdown="code-block-body"] span[style*="--sdm-c"]').first();
    await expect(highlighted).toBeVisible();
    await expect(highlighted).not.toHaveCSS('color', 'rgb(255, 255, 255)');
    await blocks.first().getByRole('button', { name: 'Expand code block' }).click();
    const overlay = page.getByRole('dialog', { name: 'Expanded code block' });
    await expect(overlay.locator('pre')).toHaveCSS('color', 'rgb(38, 38, 38)');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('expanded Python matches regular code blocks and copies the original shell command', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText(value: string) { document.documentElement.dataset.clipboard = value; return Promise.resolve(); },
      } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('python-tool-overlay');
    await prompt.press('Enter');
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.tool-block > summary');
    await expect(rows.filter({ has: page.locator('.tool-headline', { hasText: /^Ran Python$/ }) }).locator('[data-tool-icon="python"]')).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Ran Python script demo.py' }).locator('[data-tool-icon="python"]')).toHaveCount(1);
    await rows.filter({ has: page.locator('.tool-headline', { hasText: /^Ran Python$/ }) }).click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(overlay.locator('[data-tool-icon="python"]')).toHaveCount(1);
    const python = overlay.locator('pre[data-language="python"]');
    const source = 'def f(x):\n    return x + 1\n\nprint(f(4))';
    await expect(python).toHaveJSProperty('textContent', 'def f(x):\n    return x + 1\n\n\nprint(f(4))');
    await expect(python.locator('span[style*="color"]').first()).toBeVisible();
    const output = overlay.getByRole('region', { name: 'Command output' });
    await expect(output).toHaveText('5');
    const regular = page.locator('[data-streamdown="code-block"]');
    const expectSameStyle = async (actual: Locator, reference: Locator, props: string[]) => {
      for (const property of props) {
        const value = await reference.evaluate((node, name) => getComputedStyle(node).getPropertyValue(name), property);
        await expect(actual).toHaveCSS(property, value);
      }
    };
    const typography = ['font-family', 'font-size', 'line-height', 'tab-size'];
    const regularCode = regular.locator('pre');
    await expectSameStyle(python, regularCode, typography);
    await expectSameStyle(output.locator('pre'), regularCode, typography);
    await expectSameStyle(overlay.locator('.tool-detail-card'), regular, ['background-color', 'border-top-color', 'border-top-left-radius']);
    await expectSameStyle(overlay.locator('.tool-section-label').filter({ hasText: /^Python$/ }), regular.locator('[data-streamdown="code-block-header"]'), ['color', 'font-size', 'min-height', 'padding-inline-start', 'border-bottom-width']);
    await expect(output.locator('pre')).toHaveCSS('white-space', 'pre-wrap');
    await overlay.getByRole('button', { name: 'Copy command', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-clipboard', "python3 - <<PY\n" + source + '\nPY');
    await page.keyboard.press('Escape');
    await page.locator('.tool-block > summary').filter({ hasText: 'Ran Python script demo.py' }).click();
    await expect(overlay.locator('pre.tool-arguments')).toHaveText('python demo.py');
    await expect(python).toHaveCount(0);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('inline and heredoc JavaScript are pretty-printed while Raw and clipboard preserve commands', async ({ page, context }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.url });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('node-source-overlay');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture Node source complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.tool-block > summary');
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    const inline = "node -e 'const x={a:1};console.log(x)'";
    const heredoc = "node <<'JS'\nconst y={b:2};console.log(y)\nJS";
    await rows.filter({ hasNot: page.locator('.tool-group-title') }).filter({ has: page.locator('.tool-headline', { hasText: /^Ran JavaScript$/ }) }).click();
    await expect(overlay.locator('pre[data-language="javascript"]')).toHaveJSProperty('textContent','const x = { a: 1 };\nconsole.log(x);');
    await overlay.getByRole('button',{name:'Raw',exact:true}).click();
    await expect(overlay.locator('pre.tool-arguments')).toHaveJSProperty('textContent',inline);
    await overlay.getByRole('button',{name:'Copy command',exact:true}).click();
    await expect(overlay.getByRole('button',{name:'Copied',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await prompt.focus();
    await page.keyboard.press('Control+V');
    await expect(prompt).toHaveValue(inline);
    await prompt.fill('');
    await rows.filter({has:page.locator('.tool-group-title')}).click();
    await expect(overlay.locator('pre[data-language="javascript"]')).toHaveJSProperty('textContent','const y = { b: 2 };\nconsole.log(y);');
    await expect(overlay.getByText('Combined output',{exact:true})).toBeVisible();
    await overlay.getByRole('button',{name:'Copy command 1',exact:true}).click();
    await expect(overlay.getByRole('button',{name:'Copied',exact:true})).toBeVisible();
    await overlay.getByRole('button',{name:'Raw',exact:true}).click();
    await expect(overlay.locator('pre.tool-arguments')).toHaveJSProperty('textContent',heredoc+'\nnode --test tests/example.mjs');
    await page.keyboard.press('Escape');
    await prompt.focus();
    await page.keyboard.press('Control+V');
    await expect(prompt).toHaveValue(heredoc);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('immediate plain-text paste after three backticks keeps the full code body', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const fence = '```';
    const paste = async (body: string) => {
      await prompt.fill(fence);
      await prompt.press('End');
      // insertText reproduces the native text insertion path of a plain-text paste.
      await page.keyboard.insertText(body);
      await expect(prompt).toHaveValue(fence + body);
      await prompt.press('Enter');
    };
    await paste("print('single line')" + fence);
    const bubble = page.getByRole('article', { name: 'You message', exact: true });
    await expect(bubble.last().locator('[data-streamdown="code-block"] pre')).toHaveJSProperty('textContent', "print('single line')");
    await paste("first line\n  last line" + fence + "\n\nBack to prose.");
    await expect.poll(() => bubble.last().locator('[data-streamdown="code-block"] pre').innerText()).toBe('first line\n  last line');
    await expect(bubble.last().getByText('Back to prose.', { exact: true })).toBeVisible();
    await paste('first without a closing fence\nlast without a closing fence');
    await expect.poll(() => bubble.last().locator('[data-streamdown="code-block"] pre').innerText()).toBe('first without a closing fence\nlast without a closing fence');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('pasted code remains a full block next to prose or whitespace', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const bubbles = page.getByRole('article', { name: 'You message', exact: true });
    const send = async (value: string) => {
      const count = await bubbles.count();
      await prompt.fill(value);
      await prompt.press('Enter');
      await expect(bubbles).toHaveCount(count + 1);
      return bubbles.last();
    };
    const marker = '```';
    let bubble = await send('Terminal output: ' + marker + 'first line\nsecond line\n' + marker + '\n\nMore prose.');
    await expect(bubble.getByText('Terminal output:', { exact: true })).toBeVisible();
    await expect.poll(() => bubble.locator('pre').innerText()).toBe('first line\nsecond line');
    await expect(bubble.getByText('More prose.', { exact: true })).toBeVisible();
    bubble = await send(marker + '  indented code' + marker);
    await expect.poll(() => bubble.locator('pre').innerText()).toBe('  indented code');
    bubble = await send(marker + '\nfirst line\nlast line' + marker);
    await expect.poll(() => bubble.locator('pre').innerText()).toBe('first line\nlast line');
    bubble = await send(marker + '\nplot with literal ticks' + marker + '\n' + marker);
    await expect.poll(() => bubble.locator('pre').innerText()).toBe('plot with literal ticks' + marker);
    bubble = await send('Use ' + marker + 'inline literal' + marker + ' here.');
    await expect(bubble.locator('p > code')).toHaveText('inline literal');
    await expect(bubble.locator('pre')).toHaveCount(0);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
