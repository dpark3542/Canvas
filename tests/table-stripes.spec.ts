import { expect, test, type Locator } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('Markdown tables alternate body row colors in both chat roles and the expanded view', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex, dev: true });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Measurements:\n\n| Sample | Value |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2 |\n| Gamma | 3 |\n| Delta | 4 |');
    await prompt.press('Enter');

    async function expectStripes(table: Locator) {
      const rows = table.locator('tbody > tr');
      await expect(rows).toHaveCount(4);
      const colors = await rows.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
      expect(colors[0]).toBe(colors[2]);
      expect(colors[1]).toBe(colors[3]);
      expect(colors[0]).not.toBe(colors[1]);
      await expect(table.locator('thead > tr')).not.toHaveCSS('background-color', colors[1]);
      await expect(rows.nth(1).getByRole('cell').first()).toHaveCSS('color', 'rgb(38, 38, 38)');
      return colors;
    }

    for (const name of ['You message', 'Codex message']) {
      const message = page.getByRole('article', { name, exact: true }).last();
      const inlineColors = await expectStripes(message.getByRole('table'));
      await message.getByRole('button', { name: 'Expand table', exact: true }).click();
      const expanded = page.getByRole('dialog', { name: 'Expanded table', exact: true });
      expect(await expectStripes(expanded.getByRole('table'))).toEqual(inlineColors);
      await expanded.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(expanded).toHaveCount(0);
    }
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
