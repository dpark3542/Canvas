import { test, expect, type Page } from '@playwright/test';
import { createTopLevelFolder, newUnsortedChat } from './browser-helpers.ts';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, testPng } from './fixture.ts';

let fixture: Awaited<ReturnType<typeof createFixture>>;
let app: Awaited<ReturnType<typeof createCanvasServer>>;
test.beforeAll(async () => {
  fixture = await createFixture();
  app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
});
test.afterAll(async () => { await app?.close(); await fixture?.close(); });
async function connect(page: Page) {
  await page.goto(`${app.url}/#${app.token}`);
  await expect(page.getByRole('button', { name: 'Unsorted', exact: true })).toBeEnabled();
}
async function createChat(page: Page) {
  await newUnsortedChat(page);
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled();
}

test('Canvas uses light colors even when the OS prefers dark', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await connect(page);
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  const colors = () => page.locator('html').evaluate(root => {
    const style = getComputedStyle(root);
    return {
      scheme: style.colorScheme.split(' ').sort(),
      foreground: style.color,
      sidebar: style.getPropertyValue('--sidebar').trim(),
      skill: style.getPropertyValue('--skill-fill').trim(),
      code: style.getPropertyValue('--code').trim(),
    };
  });
  const darkPreference = await colors();
  expect(darkPreference).toEqual({
    scheme: ['light', 'only'], foreground: 'rgb(38, 38, 38)', sidebar: '#fafafa', skill: '#efe3f8', code: '#fafafa',
  });
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await colors()).toEqual(darkPreference);
});

test('Canvas renders a Codex conversation, tool activity, rename and interruption', async ({ page }) => {
  await connect(page); await createChat(page);
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('use-tool');
  await page.getByRole('button', { name: 'Send prompt' }).click();
  await expect(page.getByText('Fixture reply: use-tool')).toBeVisible();
  await page.getByTitle('Show activity').click();
  await expect(page.locator('.tool-activity')).toHaveCount(1);
  await page.getByRole('button', { name: /^Rename session:/ }).click();
  await page.getByRole('textbox', { name: 'Session name', exact: true }).fill('Codex proof');
  await page.getByRole('textbox', { name: 'Session name', exact: true }).press('Enter');
  await expect(page.locator('.session-row[aria-current=page]')).toContainText('Codex proof');

  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('slow');
  await page.getByRole('button', { name: 'Send prompt' }).click();
  await expect(page.getByRole('button', { name: 'Interrupt generation' })).toBeVisible();
  await page.getByRole('button', { name: 'Interrupt generation' }).click();
  await expect(page.getByText('Interrupted')).toBeVisible();
});

test('clicking the chat title renames inline and keeps an unsuccessful edit for retry', async ({ page }) => {
  await connect(page); await createChat(page);
  const header = page.locator('.session-header');
  const title = header.getByRole('button', { name: 'Rename session: New chat', exact: true });
  await expect(header.getByRole('button')).toHaveCount(1);
  await title.click();
  const edit = header.getByRole('textbox', { name: 'Session name', exact: true });
  await expect(edit).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await edit.evaluate(node => [(node as HTMLInputElement).selectionStart, (node as HTMLInputElement).selectionEnd])).toEqual([0, 'New chat'.length]);
  await edit.fill('Rename in place');
  await page.route('**/api/rename', route => route.fulfill({ status: 409, json: { error: 'Rename failed' } }));
  await edit.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Rename failed');
  await expect(edit).toHaveValue('Rename in place');
  await page.unroute('**/api/rename');
  await edit.press('Enter');
  await expect(header.getByRole('button', { name: 'Rename session: Rename in place' })).toBeFocused();
  await expect(page.locator('.session-row[aria-current=page]')).toContainText('Rename in place');
});

test('a turn finished in the background stays unread until its conversation is reopened', async ({ page }) => {
  await connect(page);
  const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
  const send = page.getByRole('button', { name: 'Send prompt' });
  const conversation = page.getByLabel('Conversation', { exact: true });
  const row = (name: string) => page.locator('.session-row').filter({ hasText: name });
  async function createNamedChat(name: string) {
    await createChat(page);
    await page.getByRole('button', { name: /^Rename session:/ }).click();
    await page.getByRole('textbox', { name: 'Session name', exact: true }).fill(name);
    await page.getByRole('textbox', { name: 'Session name', exact: true }).press('Enter');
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
  const compactedRow = conversation.getByRole('status').filter({ hasText: /^Context compacted$/ });
  await expect(compactedRow).toBeVisible();
  await expect(conversation.getByText('History reply 79', { exact: true })).toBeInViewport();
  const workRow = conversation.locator('.work-log-toggle').last();
  for (const property of ['height', 'font-size', 'line-height', 'color']) {
    await expect(compactedRow).toHaveCSS(property, await workRow.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property));
  }
  await expect.poll(() => historyRequests).toBeGreaterThanOrEqual(2); // enough to fill the viewport
  await row(other.id).click();
  await expect(conversation.getByText('History reply 0', { exact: true })).toBeVisible();
  await row(compacted.id).click();
  await expect(row(compacted.id)).toHaveAttribute('aria-current', 'page');
  await expect(conversation.getByText('History reply 79', { exact: true })).toBeInViewport();
  await expect(conversation.getByText('History prompt 0', { exact: true })).toHaveCount(0);
  await expect(conversation.getByText('History reply 78', { exact: true })).toHaveCount(1);
  await expect(conversation.getByText('History reply 79', { exact: true })).toHaveCount(1);
  await expect.poll(() => historyRequests).toBeGreaterThanOrEqual(4);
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
  await expect.poll(() => historyRequests).toBeGreaterThanOrEqual(1); // fetching does not prepend
  await expect(conversation.getByText('History reply 78', { exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(conversation.getByText('History reply 78', { exact: true })).toHaveCount(1);
  await expect(latest).toBeInViewport();
  await expect(conversation.getByText('History prompt 0', { exact: true })).toHaveCount(0);
  await expect.poll(() => conversation.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
});


test('the entire older history warms at the bottom and prepends without a scroll jump', async ({ page }) => {
  const chat = fixture.codex.seedHistory(fixture.cwd, 100);
  await connect(page);
  const conversation = page.getByLabel('Conversation', { exact: true });
  const history = (request: import('@playwright/test').Request) =>
    new URL(request.url()).pathname === '/api/history' && request.postDataJSON().sessionId === chat.id;
  let historyRequests = 0;
  page.on('request', request => { if (history(request)) historyRequests++; });
  const prefetched = page.waitForResponse(response => history(response.request()));
  await page.locator(`[data-session-path="${chat.id}"]`).click();
  await expect(conversation.getByText('History reply 99', { exact: true })).toBeInViewport();
  const earliest = conversation.locator('[data-message]').first();
  const firstBody = await earliest.textContent();
  expect((await prefetched).ok()).toBe(true);
  await expect.poll(() => historyRequests).toBe(4);
  await expect.poll(() => conversation.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await conversation.evaluate(el => { el.scrollTop = Math.floor(el.clientHeight); });
  await expect(earliest).toHaveText(firstBody!);
  await expect(conversation.getByRole('button', { name: 'Loading earlier messages' })).toHaveCount(0);

  const { key, top } = await conversation.evaluate(el => {
    el.scrollTop = 75;
    const view = el.getBoundingClientRect();
    const anchor = [...el.querySelectorAll<HTMLElement>('[data-message-key]')].find(row => row.getBoundingClientRect().bottom > view.top)!;
    return { key: anchor.dataset.messageKey!, top: anchor.getBoundingClientRect().top - view.top };
  });
  await expect(earliest).not.toHaveText(firstBody!);
  await expect.poll(() => conversation.evaluate((el, { key, top }) => {
    const anchor = el.querySelector(`[data-message-key="${CSS.escape(key)}"]`)!;
    return Math.abs(anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - top);
  }, { key, top })).toBeLessThan(2);
  expect(historyRequests).toBe(4);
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
  await expect(reply.getByRole('link', { name: 'Workspace file' })).toHaveAttribute('href', /^vscode:\/\/file\/.+\/src\/App\.tsx$/);
  await expect(reply).toContainText('Unsupported action');
  await expect(reply.getByRole('link', { name: 'Unsupported action' })).toHaveCount(0);
  await expect(reply.getByRole('button', { name: 'Unsupported action' })).toHaveCount(0);
  const [tab] = await Promise.all([page.waitForEvent('popup'), link.press('Enter')]);
  await expect(tab.getByText('Fixture link destination')).toBeVisible();
  expect(new URL(page.url()).origin).toBe(app.url);
  await tab.close();
});

test('clicking a chat opens it; dragging the same row moves it', async ({ page }) => {
  const chat = fixture.codex.seedHistory(fixture.cwd, 2);
  await connect(page);
  await createTopLevelFolder(page);
  const folder = page.getByRole('region', { name: 'Folder New folder', exact: true });
  const unsorted = page.getByRole('region', { name: 'Folder Unsorted' }).first();
  const row = page.locator(`[data-session-path="${chat.id}"]`);
  await expect(row).toHaveAttribute('draggable', 'true');
  await row.click();
  await expect(row).toHaveAttribute('aria-current', 'page');
  await expect(unsorted.locator(`[data-session-path="${chat.id}"]`)).toHaveCount(1);
  await row.dragTo(folder.getByRole('button', { name: 'New folder', exact: true }));
  await expect(folder.locator(`[data-session-path="${chat.id}"]`)).toHaveCount(1);
  await row.click({ button: 'right' });
  const actions = page.getByRole('group', { name: 'Chat actions' });
  await expect(actions.getByRole('button')).toHaveText(['Rename', 'Archive chat', 'Delete chat']);
  await expect(actions.locator('button > svg')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await row.dragTo(unsorted.getByRole('button', { name: 'Unsorted', exact: true }));
  await expect(unsorted.locator(`[data-session-path="${chat.id}"]`)).toHaveCount(1);
});

test('Codex replies display workspace images inline, including after reload', async ({ page }) => {
  await writeFile(join(fixture.cwd, 'build preview.png'), testPng);
  await connect(page);
  await createChat(page);
  const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await prompt.fill('![Build screenshot](./build%20preview.png)\n\n![Missing screenshot](./missing.png)\n\n![External graphic](https://example.invalid/image.png)');
  await page.getByRole('button', { name: 'Send prompt' }).click();
  const assistant = page.getByRole('article', { name: 'Codex message' }).last();
  const image = assistant.getByRole('img', { name: 'Build screenshot' });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1);
  await expect(assistant.getByText('Missing screenshot', { exact: true })).toBeVisible();
  await expect(assistant).toContainText('External graphic');
  await expect(assistant.locator('img')).toHaveCount(1);
  await expect(page.getByRole('article', { name: 'You message' }).last().locator('img')).toHaveCount(0);
  await page.reload();
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1);
});

test('copy and edit actions share hover and focus visibility', async ({ page }) => {
  await connect(page);
  await createChat(page);
  const input = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await input.fill('Show message actions');
  await page.getByRole('button', { name: 'Send prompt' }).click();
  const user = page.getByRole('article', { name: 'You message' }).last();
  const assistant = page.getByRole('article', { name: 'Codex message' }).last();
  const edit = user.getByRole('button', { name: 'Rewrite message' });
  const copy = assistant.getByRole('button', { name: 'Copy message' });
  await expect(edit.locator('svg')).toHaveAttribute('width', '18');
  await input.hover();
  for (const control of [edit, copy]) await expect(control.locator('..')).toHaveCSS('opacity', '0');
  for (const [message, control] of [[user, edit], [assistant, copy]]) {
    await message.hover();
    await expect(control.locator('..')).toHaveCSS('opacity', '1');
    await input.hover();
    await control.focus();
    await expect(control.locator('..')).toHaveCSS('opacity', '1');
    await input.focus();
    await expect(control.locator('..')).toHaveCSS('opacity', '0');
  }
});

test('bookmarks images and tables without changing code bookmark IDs', async ({ page }) => {
  await writeFile(join(fixture.cwd, 'bookmarked.png'), testPng);
  await connect(page);
  await createChat(page);
  const id = app.agent.view.state!.sessionId;
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill([
    '![Dependency graph](./bookmarked.png)',
    '| Package | Version |\n| --- | --- |\n| Canvas | 1.2 |',
    '```js\nconsole.log(42);\n```',
  ].join('\n\n'));
  await page.getByRole('button', { name: 'Send prompt' }).click();
  const reply = page.getByRole('article', { name: 'Codex message' }).last();
  await expect.poll(() => reply.getByRole('img', { name: 'Dependency graph' }).evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1);
  await expect(reply.getByRole('table')).toContainText('Canvas');
  for (const [kind, label] of [['image', 'image'], ['table', 'table'], ['code', 'code block']]) {
    await reply.getByRole('button', { name: `Bookmark ${label}`, exact: true }).click();
    await expect.poll(() => app.metadata.get().sessionBookmarks[id]?.find(bookmark => bookmark.kind === kind)?.id).toMatch(new RegExp(`bookmark:${kind}:0$`));
  }
  const savedIds = app.metadata.get().sessionBookmarks[id].map(bookmark => bookmark.id);
  fixture.codex.omitHistoryItemTimes = true;
  await app.agent.open({ cwd: fixture.otherCwd });
  await app.agent.open({ path: id });
  for (const savedId of savedIds) {
    await expect(reply.locator(`[data-bookmark-id="${savedId}"] .block-bookmark`)).toHaveText('★');
  }
  await page.reload();
  await page.getByRole('button', { name: 'Open conversation details' }).click();
  const details = page.getByRole('complementary', { name: 'Conversation details' });
  for (const [label, kind] of [['Dependency graph', 'image'], ['Table · Package / Version', 'table']]) {
    const target = reply.locator(`[data-bookmark-id$="bookmark:${kind}:0"]`);
    await expect(target.getByRole('button', { name: `Remove ${kind}`, exact: true })).toBeVisible();
    await details.getByRole('button', { name: label, exact: true }).click();
    await expect(target).toBeInViewport();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await details.getByRole('button', { name: `Remove bookmark: ${label}`, exact: true }).click();
    await expect.poll(() => app.metadata.get().sessionBookmarks[id]?.some(bookmark => bookmark.kind === kind)).toBe(false);
  }
  await expect(reply.getByRole('button', { name: 'Remove code block', exact: true })).toBeVisible();
  fixture.codex.omitHistoryItemTimes = false;
});
