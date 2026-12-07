import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('shows a Codex failure before the first reply in a new chat', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const conversation = page.getByLabel('Conversation', { exact: true });
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('fail-before-reply');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(conversation.getByText('fail-before-reply', { exact: true })).toBeVisible();
    await expect(conversation.getByText('Fixture Codex could not connect to the model.', { exact: true })).toBeVisible({ timeout: 4000 });
    await prompt.fill('try again');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(conversation.getByText('Fixture reply: try again', { exact: true })).toBeVisible();
  } finally {
    await app.close();
    await fixture.close();
  }
});
