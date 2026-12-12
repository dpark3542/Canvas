import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('sending jumps to the bottom but a later scroll up stays put during the reply', async ({ page }) => {
  const fixture = await createFixture();
  const chat = fixture.codex.seedHistory(fixture.cwd, 16);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await page.locator(`[data-session-path="${chat.id}"]`).click();
    const conversation = page.getByLabel('Conversation', { exact: true });
    const distance = () => conversation.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    const up = () => conversation.evaluate(el => { el.scrollTop -= 450; });
    await expect(conversation.getByText('History reply 15')).toBeInViewport();
    await up();
    await expect.poll(distance).toBeGreaterThan(250);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('slow message from history');
    await prompt.press('Enter');
    await expect(conversation.getByText('slow message from history')).toBeInViewport();
    await expect.poll(distance).toBeLessThan(16);

    await up();
    await expect.poll(distance).toBeGreaterThan(250);
    fixture.releaseThoughts();
    await expect(conversation.getByText('streaming finished.')).toHaveCount(1);
    await expect.poll(distance).toBeGreaterThan(250);
  } finally {
    await app.close();
    await fixture.close();
  }
});
