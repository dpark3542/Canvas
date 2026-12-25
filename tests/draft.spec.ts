import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { readFile, symlink } from 'node:fs/promises';
import { createCanvasServer } from '../server/index.ts';
import { CodexRpcError } from '../server/codex.ts';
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
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled();
}
async function attachExample(page: Page) {
  await page.locator('input[type=file]').setInputFiles({ name: 'example.png', mimeType: picture.mimeType, buffer: Buffer.from(picture.data, 'base64') });
  await expect(page.getByAltText('example.png')).toBeVisible();
}

test('sends an attachment without requiring text, but not to a text-only model', async ({ page }) => {
  await connect(page);
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption({ label: 'Fixture text' });
  await expect.poll(() => app.agent.view.state?.model?.id).toBe('fixture-text');
  await attachExample(page);
  await expect(page.getByText('This model does not accept images.', { exact: false })).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption({ label: 'Fixture' });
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

test('reopened chats render text before fetching large owned attachments, without losing images on edit', async ({ page }) => {
  // PNG decoders accept trailing bytes. This takes the transcript over its
  // entire JSON page budget if the image were sent inline as before.
  const png = Buffer.concat([Buffer.from(testPng, 'base64'), Buffer.alloc(400 * 1024)]);
  await app.agent.command(sessionId, { type: 'prompt', message: 'Photo caption', images: [{ ...picture, data: png.toString('base64') }] });
  await expect.poll(() => app.agent.snapshot().transcript.busy).toBe(false);
  await app.agent.open({ cwd: fixture.cwd });
  await app.agent.open({ path: sessionId });
  const snapshot = app.agent.snapshot();
  expect(JSON.stringify(snapshot).length).toBeLessThan(16 * 1024);
  const message = snapshot.transcript.messages.find(message => message.role === 'user');
  const content = message?.role === 'user' && Array.isArray(message.content) ? message.content : [];
  const image = content.find(block => block.type === 'image');
  expect(image).toMatchObject({ attachment: expect.stringMatching(/\.png$/) });
  expect(image).not.toHaveProperty('data');
  const name = image && 'attachment' in image ? image.attachment : '';
  const endpoint = `/api/chat-attachment?name=${encodeURIComponent(name)}`;
  expect((await fetch(app.url + endpoint)).status).toBe(401);

  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const loading = page.waitForRequest(request => request.url().endsWith(endpoint));
  await page.route('**/api/chat-attachment?*', async route => { await gate; await route.continue(); });
  try {
    await connect(page);
    await expect(conversation(page).getByText('Photo caption', { exact: true })).toBeVisible();
    await loading;
    const picture = conversation(page).getByAltText('Codex attachment');
    expect(await picture.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(0);
    unblock();
    await expect.poll(() => picture.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const response = await page.request.get(app.url + endpoint);
    expect(response.status()).toBe(200);
    expect(await response.body()).toEqual(png);
    expect((await page.request.get(app.url + '/api/chat-attachment?name=..%2F' + name)).status()).toBe(404);

    if (process.platform !== 'win32') {
      const redirected = 'e925d260-c7ce-4e35-aa4a-5419d53ae82e.png';
      await symlink(join(fixture.root, 'ui', 'attachments', name), join(fixture.root, 'ui', 'attachments', redirected));
      expect((await page.request.get(app.url + '/api/chat-attachment?name=' + redirected)).status()).toBe(404);
    }

    await app.agent.rewrite(sessionId, snapshot.history.revision, snapshot.history.offset, 'Edited photo caption');
    const input = (fixture.requests.filter(entry => entry.method === 'turn/start').at(-1)?.params as { input: { type: string; path?: string }[] }).input;
    const copy = input.find(entry => entry.type === 'localImage');
    expect(copy?.path).toBeTruthy();
    expect(await readFile(copy!.path!)).toEqual(png);
  } finally {
    unblock();
  }
});

test('Enter clears a submitted draft before admission and preserves identical new typing', async ({ page }) => {
  await connect(page);
  await prompt(page).fill('Same text');
  await attachExample(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const request = page.waitForRequest('**/api/command');
  await page.route('**/api/command', async route => { await gate; await route.continue(); });
  try {
    await prompt(page).press('Enter');
    await request;
    await expect(prompt(page)).toHaveValue('');
    await expect(page.getByAltText('example.png')).toHaveCount(0);
    await prompt(page).fill('Same text');
    await prompt(page).press('Enter');
    await expect(prompt(page)).toHaveValue('Same text');
    release();
    await expect(conversation(page).getByText('Fixture reply: Same text', { exact: true })).toBeVisible();
    await expect(prompt(page)).toHaveValue('Same text');
    expect(fixture.requests.filter(entry => entry.method === 'turn/start')).toHaveLength(1);
    const input = (fixture.requests.filter(entry => entry.method === 'turn/start')[0]?.params as { input: { type: string }[] }).input;
    expect(input.filter(entry => entry.type === 'localImage')).toHaveLength(1);
  } finally { release(); }
});

test('a definitive rejection restores text and attachment without overwriting a fresh draft', async ({ page }) => {
  await connect(page);
  await prompt(page).fill('Rejected original');
  await attachExample(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const request = page.waitForRequest('**/api/command');
  const nativeRequest = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'turn/start') {
      await gate;
      throw new CodexRpcError('Rejected test', -32602);
    }
    return nativeRequest<T>(method, params);
  };
  try {
    await prompt(page).press('Enter');
    await request;
    await expect(prompt(page)).toHaveValue('');
    await prompt(page).fill('New typing');
    release();
    await expect(page.getByText('Rejected test', { exact: true })).toBeVisible();
    await expect(prompt(page)).toHaveValue('Rejected original\n\nNew typing');
    await expect(page.getByAltText('example.png')).toBeVisible();
    expect(fixture.requests.filter(entry => entry.method === 'turn/start')).toHaveLength(0);
  } finally { release(); }
});

test('a lost response does not silently resend or overwrite a draft', async ({ page }) => {
  await connect(page);
  await prompt(page).fill('Accepted once');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const request = page.waitForRequest('**/api/command');
  await page.route('**/api/command', async route => { await gate; await route.fetch(); await route.abort(); });
  try {
    await prompt(page).press('Enter');
    await request;
    await expect(prompt(page)).toHaveValue('');
    await prompt(page).fill('Next message');
    release();
    await expect(conversation(page).getByText('Fixture reply: Accepted once', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Restore draft', exact: true })).toBeVisible();
    await expect(prompt(page)).toHaveValue('Next message');
    await prompt(page).press('Enter');
    expect(fixture.requests.filter(entry => entry.method === 'turn/start')).toHaveLength(1);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Restore draft', exact: true })).toBeVisible();
    await expect(prompt(page)).toHaveValue('Next message');
    await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
    await expect(prompt(page)).toHaveValue('Next message');
    await expect(page.getByRole('button', { name: 'Restore draft', exact: true })).toHaveCount(0);
    expect(fixture.requests.filter(entry => entry.method === 'turn/start')).toHaveLength(1);
  } finally { release(); }
});

test('an unknown native admission outcome exposes recovery instead of retrying', async ({ page }) => {
  await connect(page);
  const nativeRequest = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'turn/start') {
      await nativeRequest<T>(method, params);
      throw new CodexRpcError('Lost native acknowledgement');
    }
    return nativeRequest<T>(method, params);
  };
  await prompt(page).fill('Native admission');
  await prompt(page).press('Enter');
  await expect(page.getByText('Lost native acknowledgement', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restore draft', exact: true })).toBeVisible();
  await expect(prompt(page)).toHaveValue('');
  await prompt(page).fill('Another message');
  await prompt(page).press('Enter');
  expect(fixture.requests.filter(entry => entry.method === 'turn/start')).toHaveLength(1);
  await page.getByRole('button', { name: 'Restore draft', exact: true }).click();
  await expect(prompt(page)).toHaveValue('Native admission\n\nAnother message');
});
