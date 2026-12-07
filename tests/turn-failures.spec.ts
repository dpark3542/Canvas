import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('keeps an early Codex error below its prompt when reopening', async ({ page }) => {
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
    await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.getByRole('button', { name: 'Create chat', exact: true }).click();
    await expect(conversation.getByText('fail-before-reply', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: /^fail-before-reply Finished/ }).click();
    const user = conversation.getByRole('article', { name: 'You message' }).filter({ hasText: 'fail-before-reply' });
    const failure = conversation.getByRole('article', { name: 'Codex message' }).filter({ hasText: 'Fixture Codex could not connect to the model.' });
    await expect(user).toBeVisible();
    await expect(failure).toBeVisible();
    expect(Number(await user.getAttribute('data-position'))).toBeLessThan(Number(await failure.getAttribute('data-position')));
    await prompt.fill('try again');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(conversation.getByText('Fixture reply: try again', { exact: true })).toBeVisible();
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
