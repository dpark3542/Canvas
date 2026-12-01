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
