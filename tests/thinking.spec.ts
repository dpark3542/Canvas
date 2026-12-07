import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test.use({ viewport: { width: 390, height: 844 } });

test('wraps live and expanded thinking and renders bold Markdown', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('thinking-wrap');
    await expect(page.getByRole('button', { name: 'Send prompt' })).toBeEnabled();
    await prompt.press('Enter');

    async function expectWrapped(reasoning: ReturnType<typeof page.locator>) {
      const body = reasoning.locator('.markdown');
      const bold = body.locator('[data-streamdown="strong"]').first();
      await expect(bold).toHaveText('Checking layout');
      await expect(bold).toHaveCSS('font-weight', '600');
      await expect(body).not.toContainText('**Checking layout**');
      await expect(body.locator('code')).toHaveText('**literal**');
      const size = await body.evaluate(node => ({
        height: node.clientHeight, lineHeight: parseFloat(getComputedStyle(node).lineHeight),
        width: node.clientWidth, scrollWidth: node.scrollWidth,
      }));
      expect(size.height).toBeGreaterThan(size.lineHeight * 2);
      expect(size.scrollWidth).toBeLessThanOrEqual(size.width + 1);
    }

    await expectWrapped(page.locator('.reasoning-preview'));
    await page.getByRole('button', { name: /^Working/ }).click();
    await expectWrapped(page.getByRole('group', { name: 'Reasoning', exact: true }));
  } finally {
    await app.close();
    await fixture.close();
  }
});
