import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

const markdown = [
  'A small collection of rendered content.',
  '![Mountain illustration](https://example.test/mountain.svg)',
  '~~~python\ndef greet(name):\n    return f"Hello, {name}!"\n\nprint(greet("World"))\n~~~',
  '~~~mermaid\nflowchart LR\n  A[Read input] --> B[Process] --> C[Return result]\n~~~',
  '| Stage | Status |\n| --- | --- |\n| Build | Ready |\n| Test | Passed |',
].join('\n\n');

// Deterministic, local test image; screenshots are captured from the actual
// running Canvas application, with its normal Markdown renderer.
const image = '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="230" viewBox="0 0 460 230"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#7895b3"/><stop offset="1" stop-color="#f5d9b5"/></linearGradient></defs><rect width="460" height="230" fill="url(#sky)"/><circle cx="323" cy="54" r="29" fill="#fff1d5"/><path d="M0 151L105 28 220 151 305 80 460 163V230H0Z" fill="#54768b"/><path d="M0 163L76 102 157 173 257 110 385 182 460 136V230H0Z" fill="#385b69"/><path d="M0 187Q170 161 460 196V230H0Z" fill="#7faaa8"/><path d="M150 207h151M214 214h92" stroke="#c8ddcf" stroke-width="2" opacity=".65"/></svg>';

test('inline artifacts are centered and borderless with hover and keyboard-only actions', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 1000 });
  const fixture = await createFixture();
  const chat = fixture.codex.seedConversation(fixture.cwd, 'Show me a few content examples.', markdown);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.route('https://example.test/mountain.svg', route => route.fulfill({ contentType: 'image/svg+xml', body: image }));
    await app.agent.open({ path: chat.path });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const reply = page.getByRole('article', { name: 'Codex message' }).last();
    const imageBox = reply.locator('.embedded-image-block');
    const code = reply.locator('[data-streamdown="code-block"]');
    const diagram = reply.locator('[data-streamdown="mermaid-block"]');
    const table = reply.locator('[data-streamdown="table-wrapper"]');
    await expect(imageBox).toHaveAttribute('data-image-state', 'loaded');
    await expect(diagram.locator('svg[viewBox]')).not.toHaveCount(0);
    await expect(code.locator('[data-streamdown="code-block-header"]')).toBeHidden();
    await expect(code).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(diagram).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(reply.locator('.block-bookmark')).toHaveCount(0);
    await page.mouse.move(5, 5);
    for (const [box, content] of [[imageBox, 'img'], [code, '[data-streamdown="code-block-body"]'], [diagram, '.mermaid-stage'], [table, '.table-stage']] as const) {
      const expand = box.getByRole('button', { name: /^Expand / });
      await expect(expand).toHaveCSS('opacity', '0');
      await expect(box).toHaveCSS('border-top-width', '0px');
      const before = await box.boundingBox();
      const center = await box.evaluate(el => {
        const box = el.getBoundingClientRect(), markdown = el.closest('.markdown')!.getBoundingClientRect();
        return Math.abs((box.left + box.right - markdown.left - markdown.right) / 2);
      });
      expect(center).toBeLessThan(2);
      await box.hover();
      await expect(expand).toHaveCSS('opacity', '1');
      const contentBounds = await box.locator(content).boundingBox();
      for (const action of await box.locator('.canvas-box-expand, .block-copy, .mermaid-controls').all()) {
        const actionBounds = await action.boundingBox();
        expect(actionBounds!.y + actionBounds!.height).toBeLessThanOrEqual(contentBounds!.y);
      }
      const after = await box.boundingBox();
      expect(after?.width).toBe(before?.width);
      expect(after?.height).toBe(before?.height);
      await page.mouse.move(5, 5);
      await expect(expand).toHaveCSS('opacity', '0');
    }
    const expand = imageBox.getByRole('button', { name: 'Expand image' });
    await expand.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(expand).toBeFocused();
    await expect(expand).toHaveCSS('opacity', '1');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Expanded image' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Expanded image' })).toHaveCount(0);
    await expect(expand).toBeFocused();
    // Real copy/paste using the existing browser clipboard writer.
    await code.hover();
    await code.getByRole('button', { name: 'Copy code' }).click();
    await expect(code.getByRole('button', { name: 'Copied' })).toBeVisible();
    await prompt.focus();
    await page.keyboard.press('Control+V');
    await expect(prompt).toHaveValue(/def greet\(name\):/);
    await prompt.fill('');
    await prompt.focus();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    const rows = pane.locator('.output-row');
    await expect(rows).toHaveCount(0);
    await page.keyboard.press('Escape');
    await prompt.fill(markdown);
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(page.getByRole('article', { name: 'Codex message' })).toHaveCount(2);
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(rows).toHaveCount(4);
    await expect(rows.locator('.output-row-type')).toHaveText(['Table', 'Mermaid', 'Code', 'Image']);
    await expect(rows.locator('.output-row-label')).toHaveText(['Stage / Status', 'Read input', 'def greet(name):', 'Mountain illustration']);
    await page.mouse.move(5, 5);
    const screenshotDir = process.env.CANVAS_ARTIFACT_SCREENSHOTS;
    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, 'canvas-outputs.png') });
      await imageBox.hover();
      await page.screenshot({ path: join(screenshotDir, 'canvas-outputs-hover.png') });
      await page.mouse.move(5, 5);
    }
    const scroll = await page.locator('.conversation').evaluate(el => el.scrollTop);
    await rows.last().click();
    const expanded = page.getByRole('dialog', { name: 'Expanded image' });
    await expect(expanded).toBeVisible();
    await expect(expanded).toHaveCSS('opacity', '1');
    if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'canvas-output-fullscreen.png') });
    await page.keyboard.press('Escape');
    await expect(expanded).toHaveCount(0);
    await expect(rows.last()).toBeFocused();
    expect(await page.locator('.conversation').evaluate(el => el.scrollTop)).toBeCloseTo(scroll, 0);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('touch-only browsers keep existing artifact actions visible and tappable', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 740 } });
  const page = await context.newPage();
  const fixture = await createFixture();
  const chat = fixture.codex.seedConversation(fixture.cwd, 'Show an example.', '~~~python\nprint("Hello")\n~~~');
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ path: chat.path });
    await page.goto(`${app.url}/#${app.token}`);
    const code = page.getByRole('article', { name: 'Codex message' }).last().locator('[data-streamdown="code-block"]');
    const expand = code.getByRole('button', { name: 'Expand code block' });
    await expect(expand).toHaveCSS('opacity', '1');
    await expand.tap();
    const dialog = page.getByRole('dialog', { name: 'Expanded code block' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close expanded view' }).tap();
    await expect(dialog).toHaveCount(0);
  } finally { await context.close(); await app.close(); await fixture.close(); }
});

test('legacy history is never backfilled; generated outputs survive reopening independently of history', async ({ page }) => {
  const fixture = await createFixture();
  const chat = fixture.codex.seedConversation(fixture.cwd, 'Old session', '~~~python\nprint("legacy")\n~~~', '~~~python\nprint("earliest")\n~~~');
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ path: chat.path });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    await expect(pane.locator('.output-row')).toHaveCount(0);
    await expect(pane.getByRole('button', { name: /load earlier outputs/i })).toHaveCount(0);
    await page.keyboard.press('Escape');
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    for (const label of ['first new', 'second new']) {
      await prompt.fill(`Example:\n\n~~~python\nprint("${label}")\n~~~`);
      await page.getByRole('button', { name: 'Send prompt' }).click();
      await expect.poll(async () => (await app.agent.outputs.list(chat.path)).some(output => output.label.includes(label))).toBe(true);
    }
    // Force the first generated output beyond the initial transcript page.
    for (let i = 0; i < 23; i++) {
      await app.agent.command(chat.path, { type: 'prompt', message: `Filler ${i}` });
      await expect.poll(() => app.agent.view.transcript.busy).toBe(false);
    }
    await app.agent.open({ cwd: fixture.otherCwd });
    await app.agent.open({ path: chat.path });
    await page.reload();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(pane.locator('.output-row-label')).toHaveText(['print("second new")', 'print("first new")']);
    const early = pane.getByTitle('print("first new")', { exact: true });
    await expect(page.locator('.conversation .answer-block').filter({ hasText: 'print("first new")' })).toHaveCount(0);
    const count = await page.locator('.conversation [data-message]').count();
    const scroller = page.locator('.conversation');
    const before = await scroller.evaluate(el => el.scrollTop);
    const historyRequests: string[] = [];
    page.on('request', request => { if (request.url().endsWith('/api/history')) historyRequests.push(request.url()); });
    await early.click();
    const expanded = page.getByRole('dialog', { name: 'Expanded code block' });
    await expect(expanded.locator('pre')).toContainText('first new');
    await expanded.locator('pre').evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    });
    await page.keyboard.press('Escape');
    await expect(expanded).toBeVisible();
    expect(await page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(expanded).toHaveCount(0);
    await expect(early).toBeFocused();
    expect(historyRequests).toHaveLength(0);
    expect(await page.locator('.conversation [data-message]').count()).toBe(count);
    expect(await scroller.evaluate(el => el.scrollTop)).toBeCloseTo(before, 0);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
