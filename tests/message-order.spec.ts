import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

async function openChat(page: Page) {
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('button', { name: 'Create chat', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled();
}
async function send(page: Page, text: string, control = 'Send prompt') {
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(text);
  await page.getByRole('button', { name: control, exact: true }).click();
}
async function expectOrder(page: Page, first: string, second: string) {
  const conversation = page.getByLabel('Conversation', { exact: true });
  const prompt = conversation.getByRole('article', { name: 'You message' }).filter({ hasText: first });
  const reply = conversation.getByRole('article', { name: 'Codex message' }).filter({ hasText: second });
  await expect(prompt).toHaveCount(1);
  await expect(reply).toHaveCount(1);
  expect(Number(await prompt.getAttribute('data-position'))).toBeLessThan(Number(await reply.getAttribute('data-position')));
}

test('a fast reply after changing models stays below its prompt', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await openChat(page);
    await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption({ label: 'Fixture text' });
    await expect.poll(() => app.agent.view.state?.model?.id).toBe('fixture-text');
    await send(page, 'reply-before-echo');
    await expectOrder(page, 'reply-before-echo', 'Reply after model switch.');
  } finally {
    await page.close(); await app.close(); await fixture.close();
  }
});

test('a new reply to steering stays below that message live and after reopening', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await send(page, 'thinking-live');
    await expect(page.getByText('streaming', { exact: true })).toBeVisible();
    await send(page, 'steer to a separate reply', 'Steer response');
    await expectOrder(page, 'steer to a separate reply', 'Reply to the steering message.');
    fixture.releaseThoughts();
    await expect(page.getByText('streaming finished.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeVisible();
    await openChat(page);
    await page.getByRole('button', { name: /^thinking-live Finished/ }).click();
    await expectOrder(page, 'steer to a separate reply', 'Reply to the steering message.');
  } finally {
    await page.close(); await app.close(); await fixture.close();
  }
});
