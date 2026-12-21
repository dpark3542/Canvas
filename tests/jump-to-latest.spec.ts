import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('return button is centered without reflow and resumes following live output', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex, dev: true });
  try {
    const chat = seedHistory(fixture.codex, fixture.cwd, 40);
    await app.agent.open({ path: chat.path });
    await app.agent.command(chat.id, { type: 'prompt', message: 'thinking-live' });
    await page.goto(`${app.url}/#${app.token}`);
    const pane = page.getByLabel('Conversation', { exact: true });
    await expect(pane.getByText('streaming', { exact: true })).toBeVisible();
    const button = page.getByRole('button', { name: 'Jump to latest', exact: true });
    const distance = () => pane.evaluate(el => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
    const scrollAway = () => pane.evaluate(el => { el.scrollTop -= 300; });
    await expect.poll(distance).toBeLessThan(2);
    await expect(button).toBeHidden();

    for (const width of [1050, 410]) {
      await page.setViewportSize({ width, height: 700 });
      await expect.poll(distance).toBeLessThan(2);
      const before = await pane.boundingBox();
      await scrollAway();
      await expect(button).toBeVisible();
      const buttonRect = (await button.boundingBox())!;
      const paneRect = (await pane.boundingBox())!;
      expect(paneRect).toEqual(before);
      expect(buttonRect.x + buttonRect.width / 2).toBeCloseTo(paneRect.x + paneRect.width / 2);
      expect(paneRect.y + paneRect.height - (buttonRect.y + buttonRect.height)).toBeCloseTo(7);
      await button.press('Enter');
      await expect.poll(distance).toBeLessThan(2);
      await expect(pane).toBeFocused();
      await expect(button).toBeHidden();
    }

    fixture.codex.addProgressProse(Array.from({ length: 25 }, (_, i) => `Live update paragraph ${i}.`).join('\n\n'));
    await expect(pane.getByText('Live update paragraph 24.', { exact: true })).toBeVisible();
    await expect.poll(distance).toBeLessThan(2);
    await expect(button).toBeHidden();
    fixture.releaseThoughts();
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
