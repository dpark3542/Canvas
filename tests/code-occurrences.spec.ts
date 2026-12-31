import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('code line numbers and selected identifier occurrences preserve source text', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('```javascript\nconst value = 1;\nconsole.log(value, value2);\n```');
    await prompt.press('Enter');
    const block = page.getByRole('article', { name: 'Codex message' }).last().locator('[data-streamdown="code-block"]');
    const code = block.locator('code');
    await expect(code.locator(':scope > span')).toHaveCount(2);
    await expect.poll(() => code.locator(':scope > span').first().evaluate(el => getComputedStyle(el, '::before').content)).toContain('counter(line)');
    await code.evaluate(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const at = (node.textContent ?? '').indexOf('value');
        if (at < 0) continue;
        const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 5);
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); break;
      }
    });
    await expect.poll(() => page.evaluate(() => CSS.highlights.get('canvas-code-occurrences')?.size)).toBe(1);
    await expect(code).toHaveText('const value = 1;console.log(value, value2);');
    await prompt.focus();
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await expect.poll(() => page.evaluate(() => CSS.highlights.has('canvas-code-occurrences'))).toBe(false);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
