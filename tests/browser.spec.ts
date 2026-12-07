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
  const working = conversation.locator('[data-work-state="working"]');
  await expect(working).toHaveCount(1);
  await expect(working.locator('.work-log-toggle')).toHaveText(/^Working/);
  await expect(working).toBeInViewport();
  const running = row('Background turn').getByRole('img', { name: 'Working' });
  await expect(running).toHaveCSS('color', 'rgb(154, 87, 0)');

  await row('Foreground turn').click();
  await expect(row('Foreground turn')).toHaveAttribute('aria-current', 'page');
  await expect(row('Background turn').getByRole('img', { name: 'Working' })).toBeVisible();
  await prompt.fill('foreground response');
  await send.click();
  const foregroundReply = 'Fixture reply: foreground response';
  await expect(conversation.getByText(foregroundReply, { exact: true })).toBeVisible();

  fixture.releaseThoughts();
  await expect(row('Background turn').getByRole('img', { name: 'Finished · unread' })).toHaveCSS('color', 'rgb(36, 94, 201)');
  await expect(row('Foreground turn').getByRole('img', { name: 'Finished · read' })).toHaveCSS('color', 'rgb(33, 123, 72)');
  await expect(conversation.getByText('streaming finished.', { exact: true })).toHaveCount(0);
  await expect(conversation.getByText(foregroundReply, { exact: true })).toBeVisible();

  await row('Background turn').click();
  await expect(row('Background turn')).toHaveAttribute('aria-current', 'page');
  await expect(conversation.getByText('slow background response', { exact: true })).toBeVisible();
  await expect(conversation.getByText('streaming finished.', { exact: true })).toBeVisible();
  await expect(working).toHaveCount(0);
  await expect(conversation.getByText(foregroundReply, { exact: true })).toHaveCount(0);
  await expect(row('Background turn').getByRole('img', { name: 'Finished · read' })).toBeVisible();
});


test('switching back to a compacted conversation shows the latest reply without scrolling', async ({ page }) => {
  const compacted = fixture.codex.seedHistory(fixture.cwd, 80, 'compaction');
  const other = fixture.codex.seedHistory(fixture.cwd, 1);
  await connect(page);
  const conversation = page.getByLabel('Conversation', { exact: true });
  const row = (id: string) => page.locator(`[data-session-path="${id}"]`);
  let historyRequests = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/history' && request.postDataJSON().sessionId === compacted.id) historyRequests++;
  });
  await row(compacted.id).click();
  const compactedRow = conversation.locator('summary').filter({ hasText: 'Context compacted' });
  await expect(compactedRow).toBeVisible();
  await expect(conversation.getByText('History reply 79', { exact: true })).toBeInViewport();
  const workRow = conversation.locator('.work-log-toggle').last();
  for (const property of ['height', 'font-size', 'line-height', 'color']) {
    await expect(compactedRow).toHaveCSS(property, await workRow.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property));
  }
  await row(other.id).click();
  await expect(conversation.getByText('History reply 0', { exact: true })).toBeVisible();
  await row(compacted.id).click();
  await expect(row(compacted.id)).toHaveAttribute('aria-current', 'page');
  await expect(conversation.getByText('History reply 79', { exact: true })).toBeInViewport();
  await expect(conversation.getByText('History prompt 0', { exact: true })).toHaveCount(0);
  await expect(conversation.getByText('History reply 78', { exact: true })).toHaveCount(1);
  await expect(conversation.getByText('History reply 79', { exact: true })).toHaveCount(1);
  await expect.poll(() => historyRequests).toBe(4); // two bounded pages on each open
  await expect.poll(() => conversation.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
});

test('history fills the measured viewport and stops once it is full', async ({ page }) => {
  const chat = fixture.codex.seedHistory(fixture.cwd, 80, 'large-tool');
  await page.setViewportSize({ width: 1360, height: 460 });
  await connect(page);
  const conversation = page.getByLabel('Conversation', { exact: true });
  let historyRequests = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/history' && request.postDataJSON().sessionId === chat.id) historyRequests++;
  });
  await page.locator(`[data-session-path="${chat.id}"]`).click();
  const latest = conversation.getByText('History reply 79', { exact: true });
  await expect(latest).toBeInViewport();
  await expect(conversation.getByText('History reply 78', { exact: true })).toHaveCount(0);
  expect(historyRequests).toBe(0);

  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(conversation.getByText('History reply 78', { exact: true })).toHaveCount(1);
  await expect(latest).toBeInViewport();
  await expect(conversation.getByText('History prompt 0', { exact: true })).toHaveCount(0);
  expect(historyRequests).toBe(1);
  await expect.poll(() => conversation.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
});


test('web links are native anchors and unsupported destinations stay plain text', async ({ page }) => {
  await connect(page); await createChat(page);
  const destination = 'https://example.test/docs';
  await page.context().route('https://example.test/**', route => route.fulfill({ body: 'Fixture link destination' }));
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(
    `[Documentation](${destination}) and https://example.test/reference

[Workspace file](./src/App.tsx) and [Unsupported action](javascript:void(0))`
  );
  await page.getByRole('button', { name: 'Send prompt' }).click();
  const sent = page.getByRole('article', { name: 'You message' }).last();
  await expect(sent).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await expect(sent).toHaveCSS('color', 'rgb(255, 255, 255)');
  const reply = page.getByRole('article', { name: 'Codex message' }).last();
  const link = reply.getByRole('link', { name: 'Documentation', exact: true });
  await expect(link).toHaveAttribute('href', destination);
  await expect(reply.getByRole('link', { name: 'https://example.test/reference' })).toHaveAttribute('href', 'https://example.test/reference');
  await expect(reply.getByRole('button', { name: 'Documentation' })).toHaveCount(0);
  for (const name of ['Workspace file', 'Unsupported action']) {
    await expect(reply).toContainText(name);
    await expect(reply.getByRole('link', { name })).toHaveCount(0);
    await expect(reply.getByRole('button', { name })).toHaveCount(0);
  }
  const [tab] = await Promise.all([page.waitForEvent('popup'), link.press('Enter')]);
  await expect(tab.getByText('Fixture link destination')).toBeVisible();
  expect(new URL(page.url()).origin).toBe(app.url);
  await tab.close();
});

test('chat rows open without dragging, while a grip or menu can move them', async ({ page }) => {
  const chat = fixture.codex.seedHistory(fixture.cwd, 2);
  await connect(page);
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  await page.getByRole('textbox', { name: 'Folder name' }).fill('Drag destination');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const folder = page.getByRole('region', { name: 'Folder Drag destination' });
  const unsorted = page.getByRole('region', { name: 'Folder Unsorted' }).first();
  const row = page.locator(`[data-session-path="${chat.id}"]`);
  await expect(row).toHaveAttribute('draggable', 'false');
  await row.click();
  await expect(row).toHaveAttribute('aria-current', 'page');
  await row.dragTo(folder.getByRole('button', { name: 'Drag destination', exact: true }));
  await expect(unsorted.locator(`[data-session-path="${chat.id}"]`)).toHaveCount(1);
  await row.locator('..').locator('.session-grip').dragTo(folder.getByRole('button', { name: 'Drag destination', exact: true }));
  await expect(folder.locator(`[data-session-path="${chat.id}"]`)).toHaveCount(1);
  await row.locator('..').getByLabel(/Options for/).click();
  await row.locator('..').getByRole('combobox', { name: 'Move to folder' }).selectOption({ label: 'Unsorted' });
  await expect(unsorted.locator(`[data-session-path="${chat.id}"]`)).toHaveCount(1);
});
