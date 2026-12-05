import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

let fixture: Awaited<ReturnType<typeof createFixture>>;
let app: Awaited<ReturnType<typeof createCanvasServer>>;
test.beforeAll(async () => {
  fixture = await createFixture();
  app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
});
test.afterAll(async () => { await app?.close(); await fixture?.close(); });
async function connect(page: Page) {
  await page.goto(`${app.url}/#${app.token}`);
  await expect(page.getByRole('button', { name: 'New chat', exact: true })).toBeEnabled();
}
async function createChat(page: Page) {
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('textbox', { name: 'Working directory' }).fill(fixture.cwd);
  await page.getByRole('button', { name: 'Create chat' }).click();
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled();
}

test('Canvas renders a Codex conversation, tool activity, rename and interruption', async ({ page }) => {
  await connect(page); await createChat(page);
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('use-tool');
  await page.getByRole('button', { name: 'Send prompt' }).click();
  await expect(page.getByText('Fixture reply: use-tool')).toBeVisible();
  await page.getByTitle('Show activity').click();
  await expect(page.locator('.tool-activity')).toHaveCount(1);
  await page.getByRole('button', { name: 'Rename current session' }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Codex proof');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.session-row')).toContainText('Codex proof');

  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('slow');
  await page.getByRole('button', { name: 'Send prompt' }).click();
  await expect(page.getByRole('button', { name: 'Interrupt generation' })).toBeVisible();
  await page.getByRole('button', { name: 'Interrupt generation' }).click();
  await expect(page.getByText('Interrupted')).toBeVisible();
});

test('a turn finished in the background stays unread until its conversation is reopened', async ({ page }) => {
  await connect(page);
  const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
  const send = page.getByRole('button', { name: 'Send prompt' });
  const conversation = page.getByLabel('Conversation', { exact: true });
  const row = (name: string) => page.locator('.session-row').filter({ hasText: name });
  async function createNamedChat(name: string) {
    await createChat(page);
    await page.getByRole('button', { name: 'Rename current session' }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(row(name)).toHaveAttribute('aria-current', 'page');
  }

  await createNamedChat('Background turn');
  await createNamedChat('Foreground turn');

  await row('Background turn').click();
  await expect(row('Background turn')).toHaveAttribute('aria-current', 'page');
  await prompt.fill('slow background response');
  await send.click();
  await expect(conversation.getByText('streaming', { exact: true })).toBeVisible();
  await expect(row('Background turn').getByRole('img', { name: 'Working' })).toBeVisible();

  await row('Foreground turn').click();
  await expect(row('Foreground turn')).toHaveAttribute('aria-current', 'page');
  await expect(row('Background turn').getByRole('img', { name: 'Working' })).toBeVisible();
  await prompt.fill('foreground response');
  await send.click();
  const foregroundReply = 'Fixture reply: foreground response';
  await expect(conversation.getByText(foregroundReply, { exact: true })).toBeVisible();

  fixture.releaseThoughts();
  await expect(row('Background turn').getByRole('img', { name: 'Finished · unread' })).toBeVisible();
  await expect(row('Foreground turn').getByRole('img', { name: 'Finished · read' })).toBeVisible();
  await expect(conversation.getByText('streaming finished.', { exact: true })).toHaveCount(0);
  await expect(conversation.getByText(foregroundReply, { exact: true })).toBeVisible();

  await row('Background turn').click();
  await expect(row('Background turn')).toHaveAttribute('aria-current', 'page');
  await expect(conversation.getByText('slow background response', { exact: true })).toBeVisible();
  await expect(conversation.getByText('streaming finished.', { exact: true })).toBeVisible();
  await expect(conversation.getByText(foregroundReply, { exact: true })).toHaveCount(0);
  await expect(row('Background turn').getByRole('img', { name: 'Finished · read' })).toBeVisible();
});
