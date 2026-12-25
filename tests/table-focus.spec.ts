import { expect, test, type Locator } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

function table(headers: string[], rows: string[][]) {
  const line = (cells: string[]) => '| ' + cells.join(' | ') + ' |';
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n');
}
const examples = [
  table(['Problem', 'Out-of-date data'], ['2294A','2294B','2294C','2294D','2304A','2304B'].map(id => ['[' + id + '](https://example.test/' + id + ')', id === '2294D' ? 'Missing; first unsolved in contest' : 'Missing; solved in contest'])),
  table(Array.from({ length: 8 }, (_, i) => 'Column ' + (i + 1)), [
    Array.from({ length: 8 }, (_, i) => 'Detailed heading value ' + (i + 1)),
    Array.from({ length: 8 }, (_, i) => 'Wide data entry ' + (i + 1))
  ]),
  table(['Number', 'Value'], Array.from({ length: 40 }, (_, i) => [String(i + 1), 'Row value ' + (i + 1)])),
];
async function getGeometry(dialog: Locator) {
  return dialog.evaluate(el => {
    const data = el.querySelector('table')!;
    const region = data.parentElement!;
    const shell = el.getBoundingClientRect();
    const body = data.getBoundingClientRect();
    const stage = region.getBoundingClientRect();
    const close = el.querySelector('.canvas-box-close')!.getBoundingClientRect();
    const copy = el.querySelector('.block-copy')!.getBoundingClientRect();
    const rect = (r: DOMRect) => ({ x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom });
    return { shell: rect(shell), body: rect(body), stage: rect(stage), close: rect(close), copy: rect(copy),
      shellScroll: [el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight],
      stageScroll: [region.scrollWidth, region.clientWidth, region.scrollHeight, region.clientHeight],
      fontSize: getComputedStyle(data).fontSize,
      last: rect(data.querySelector('tbody tr:last-child td:last-child')!.getBoundingClientRect()) };
  });
}
test('fullscreen table layout centers fitting content and provides a single readable scroll stage for overflow', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 880 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Tables.\n\n' + examples.join('\n\n'));
    await prompt.press('Enter');
    const reply = page.getByRole('article', { name: 'Codex message' }).last();
    const expand = reply.getByRole('button', { name: 'Expand table', exact: true });
    await expect(expand).toHaveCount(3);
    for (const i of examples.keys()) {
      await expand.nth(i).click();
      const dialog = page.getByRole('dialog', { name: 'Expanded table' });
      await expect(dialog).toBeVisible();
      const before = await getGeometry(dialog);
      // The shell never scrolls separately from its table stage. The stage
      // uses the space under the controls, rather than Streamdown's 300px cap.
      expect(before.shellScroll[0]).toBe(before.shellScroll[1]);
      expect(before.shellScroll[2]).toBe(before.shellScroll[3]);
      expect(before.stage.h).toBeGreaterThan(before.shell.h * .9);
      expect(before.stage.y).toBeGreaterThan(before.close.bottom);
      expect(before.stage.y).toBeGreaterThan(before.copy.bottom);
      expect(before.fontSize).toBe('16px');
      const stage = dialog.locator('[data-scroll-stage]');
      if (i < 2) {
        expect(before.stageScroll[2]).toBe(before.stageScroll[3]);
        expect(before.stageScroll[0]).toBe(before.stageScroll[1]);
        expect(Math.abs(before.body.x + before.body.w / 2 - before.stage.x - before.stage.w / 2)).toBeLessThan(2);
        expect(Math.abs(before.body.y + before.body.h / 2 - before.stage.y - before.stage.h / 2)).toBeLessThan(2);
        expect(before.body.x).toBeGreaterThanOrEqual(before.stage.x);
        expect(before.body.right).toBeLessThanOrEqual(before.stage.right + 1);
        expect(before.body.bottom).toBeLessThanOrEqual(before.stage.bottom + 1);
        if (i === 0) expect(before.body.w).toBeLessThan(before.stage.w * .6);
      } else {
        expect(before.stageScroll[2]).toBeGreaterThan(before.stageScroll[3]);
        expect(Math.abs(before.body.y - before.stage.y)).toBeLessThan(2);
        await stage.evaluate(el => el.scrollTop = el.scrollHeight);
        const after = await getGeometry(dialog);
        expect(after.last.bottom).toBeLessThanOrEqual(after.stage.bottom + 1);
        expect(after.last.y).toBeGreaterThanOrEqual(after.stage.y);
        await stage.evaluate(el => el.scrollTop = 0);
      }
      if (process.env.CANVAS_TABLE_SCREENSHOTS) await page.screenshot({ path: join(process.env.CANVAS_TABLE_SCREENSHOTS, 'table-' + i + '.png') });
      if (i === 1) {
        await page.setViewportSize({width:390,height:740});
        const mobile = await getGeometry(dialog);
        expect(mobile.fontSize).toBe('16px');
        expect(mobile.stage.h).toBeGreaterThan(mobile.shell.h * .9);
        expect(mobile.stageScroll[0]).toBeGreaterThan(mobile.stageScroll[1]);
        expect(Math.abs(mobile.body.x - mobile.stage.x)).toBeLessThan(2);
        await stage.evaluate(el => { el.scrollLeft = el.scrollWidth; el.scrollTop = el.scrollHeight; });
        const right = await getGeometry(dialog);
        expect(right.last.right).toBeLessThanOrEqual(right.stage.right + 1);
        expect(right.last.x).toBeGreaterThanOrEqual(right.stage.x);
        expect(right.last.bottom).toBeLessThanOrEqual(right.stage.bottom + 1);
        await stage.evaluate(el => el.scrollTo(0, 0));
        if (process.env.CANVAS_TABLE_SCREENSHOTS) await page.screenshot({ path: join(process.env.CANVAS_TABLE_SCREENSHOTS, 'table-mobile.png') });
        await page.setViewportSize({width:1366,height:880});
      }
      await dialog.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(dialog).toHaveCount(0);
    }
  } finally { await page.close(); await app.close(); await fixture.close(); }
});


test('fullscreen code removes the inline 400px viewport cap and restores its inline scroll', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 880 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const lines = Array.from({ length: 60 }, (_, i) => 'line_' + (i + 1) + ' = ' + (i + 1));
    await prompt.fill(['Code example.', '', '```python', ...lines, '```'].join('\n'));
    await prompt.press('Enter');
    const reply = page.getByRole('article', { name: 'Codex message' }).last();
    const code = reply.locator('[data-streamdown="code-block"]');
    const body = code.locator('[data-streamdown="code-block-body"]');
    await expect(body).toBeVisible();
    await expect(body).toHaveCSS('max-height', '400px');
    await body.evaluate(el => el.scrollTop = 100);
    await expect.poll(() => body.evaluate(el => el.scrollTop)).toBe(100);
    await code.getByRole('button', { name: 'Expand code block' }).click();
    const dialog = page.getByRole('dialog', { name: 'Expanded code block' });
    await expect(dialog).toBeVisible();
    await expect(body).toHaveCSS('max-height', 'none');
    expect((await body.boundingBox())!.height).toBeGreaterThan((await dialog.boundingBox())!.height * .9);
    expect(await dialog.evaluate(el => el.scrollHeight === el.clientHeight)).toBe(true);
    expect(await body.evaluate(el => el.scrollTop)).toBe(0);
    await body.evaluate(el => el.scrollTop = el.scrollHeight);
    const last = body.locator('code > span').last();
    await expect(last).toBeInViewport();
    await dialog.getByRole('button', { name: 'Close expanded view' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(body).toHaveCSS('max-height', '400px');
    await expect.poll(() => body.evaluate(el => el.scrollTop)).toBe(100);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('table column labels stay pinned during vertical scrolling and aligned during horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 880 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Measurements.\n\n' + table(
      Array.from({ length: 8 }, (_, i) => 'Measurement ' + (i + 1)),
      Array.from({ length: 50 }, (_, row) =>
        Array.from({ length: 8 }, (_, col) => 'Value ' + (row + 1) + ':' + (col + 1)))
    ));
    await prompt.press('Enter');
    await expect(page.getByRole('article', { name: 'Codex message', exact: true }).last().locator('tbody tr')).toHaveCount(50);
    await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeVisible();
    async function assertPinned(stage: Locator, horizontal = false) {
      await stage.scrollIntoViewIfNeeded();
      await stage.evaluate(el => el.scrollTo(0, 0));
      const measure = () => stage.evaluate(el => {
        const viewport = el.getBoundingClientRect();
        const top = viewport.top + el.clientTop;
        const header = el.querySelector('thead')!;
        const head = header.getBoundingClientRect();
        const first = el.querySelector('tbody tr:first-child td:last-child')!.getBoundingClientRect();
        const last = el.querySelector('tbody tr:last-child td:last-child')!.getBoundingClientRect();
        const label = header.querySelector('th:last-child')!.getBoundingClientRect();
        return {
          headerY: head.top - top, headerBottom: head.bottom - top,
          rowY: first.top - top, lastBottom: last.bottom - top,
          viewHeight: el.clientHeight, scrollTop: el.scrollTop, scrollLeft: el.scrollLeft,
          maxScroll: el.scrollHeight - el.clientHeight, maxHorizontal: el.scrollWidth - el.clientWidth,
          alignment: label.left - first.left, labelX: label.left,
          background: getComputedStyle(header).backgroundColor
        };
      });
      const initial = await measure();
      expect(initial.maxScroll).toBeGreaterThan(100);
      expect(initial.background).not.toBe('rgba(0, 0, 0, 0)');
      await stage.evaluate((el, horizontal) => {
        el.scrollTop = el.scrollHeight;
        if (horizontal) el.scrollLeft = el.scrollWidth;
      }, horizontal);
      const end = await measure();
      expect(end.scrollTop).toBeGreaterThan(100);
      expect(Math.abs(end.headerY)).toBeLessThan(2);
      expect(end.rowY).toBeLessThan(initial.rowY - 100);
      expect(end.lastBottom).toBeLessThanOrEqual(end.viewHeight + 1);
      expect(end.lastBottom).toBeGreaterThan(end.headerBottom);
      expect(Math.abs(end.alignment)).toBeLessThan(1);
      if (horizontal) {
        expect(end.maxHorizontal).toBeGreaterThan(0);
        expect(end.scrollLeft).toBeGreaterThan(0);
        expect(end.labelX).toBeLessThan(initial.labelX);
      }
      await stage.evaluate(el => el.scrollTo(0, 0));
    }
    for (const name of ['You message', 'Codex message']) {
      const message = page.getByRole('article', { name, exact: true }).last();
      await assertPinned(message.locator('.table-stage'));
      await message.getByRole('button', { name: 'Expand table', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Expanded table' });
      const stage = dialog.locator('.table-stage');
      await assertPinned(stage);
      await page.setViewportSize({ width: 390, height: 740 });
      await assertPinned(stage, true);
      await page.setViewportSize({ width: 1366, height: 880 });
      await dialog.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(dialog).toHaveCount(0);
    }
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
