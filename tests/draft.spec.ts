import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { testPng } from './image.ts';

let fixture: Awaited<ReturnType<typeof createFixture>>;
let app: Awaited<ReturnType<typeof createCanvasServer>>;
let sessionId: string;
test.beforeEach(async () => {
  fixture = await createFixture();
  app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  sessionId = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
});
test.afterEach(async () => { await app?.close(); await fixture?.close(); });

const picture = { type: 'image' as const, mimeType: 'image/png' as const, data: testPng };
const send = (page: Page) => page.getByRole('button', { name: 'Send prompt', exact: true });
const prompt = (page: Page) => page.getByRole('textbox', { name: 'Prompt', exact: true });
const conversation = (page: Page) => page.getByLabel('Conversation', { exact: true });
async function connect(page: Page) {
  await page.goto(`${app.url}/#${app.token}`);
  await expect(page.getByRole('combobox', { name: 'Model' })).toBeEnabled();
}
async function attachExample(page: Page) {
  await page.locator('input[type=file]').setInputFiles({ name: 'example.png', mimeType: picture.mimeType, buffer: Buffer.from(picture.data, 'base64') });
  await expect(page.getByAltText('example.png')).toBeVisible();
}

test('sends an attachment without requiring text, but not to a text-only model', async ({ page }) => {
  await connect(page);
  await page.getByRole('combobox', { name: 'Model' }).selectOption({ label: 'Fixture text' });
  await expect.poll(() => app.agent.view.state?.model?.id).toBe('fixture-text');
  await attachExample(page);
  await expect(page.getByText('This model does not accept images.', { exact: false })).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await page.getByRole('combobox', { name: 'Model' }).selectOption({ label: 'Fixture' });
  await expect(prompt(page)).toHaveValue('');
  await expect(send(page)).toBeEnabled();
  await send(page).click();
  await expect(conversation(page).getByText('Fixture reply: annotation', { exact: true })).toBeVisible();
  await expect(page.getByAltText('example.png')).toHaveCount(0);
  const sent = fixture.requests.find(request => request.method === 'turn/start')?.params as { input: { type: string }[] };
  expect(sent?.input.map(value => value.type)).toEqual(['localImage']);
});

test('restoring one follow-up preserves other submissions, the draft, and the restored attachment', async ({ page }) => {
  await connect(page);
  await prompt(page).fill('thinking-live');
  await send(page).click();
  await expect(conversation(page).getByText('streaming', { exact: true })).toBeVisible();
  await expect(prompt(page)).toHaveValue('');
  await app.agent.command(sessionId, { type: 'prompt', streamingBehavior: 'followUp', message: 'Queued image request', images: [picture] });
  await app.agent.command(sessionId, { type: 'prompt', streamingBehavior: 'followUp', message: 'Second queued request' });
  const rows = page.getByRole('button', { name: 'Restore pending follow-up message' });
  const first = rows.filter({ hasText: 'Queued image request' });
  await expect(rows).toHaveCount(2);

  await prompt(page).fill('An unrelated draft');
  await expect(first).toBeDisabled();
  await expect(prompt(page)).toHaveValue('An unrelated draft');
  await prompt(page).clear();
  await expect(first).toBeEnabled();

  await first.click();
  await expect(prompt(page)).toHaveValue('Queued image request');
  await expect(page.getByAltText('Restored image 1')).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Second queued request');
  expect(fixture.requests.filter(request => request.method === 'thread/queue/delete')).toHaveLength(1);
});
