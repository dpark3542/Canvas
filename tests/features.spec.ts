import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';
import { testPng } from './image.ts';
import { UNSORTED } from '../folders.ts';
let fixture: Awaited<ReturnType<typeof createFixture>>, app: Awaited<ReturnType<typeof createCanvasServer>>, previous: string | undefined;
test.beforeAll(async () => {
  fixture = await createFixture(); previous = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), customTools: fixture.customTools });
});
test.afterAll(async () => { await app?.close(); await fixture?.close(); if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
async function connect(page: Page) { await page.goto(`${app.url}/#${app.token}`); await expect(page.getByRole('button', { name: 'New chat', exact: true })).toBeEnabled(); }
async function createChat(page: Page) {
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('textbox', { name: 'Working directory' }).fill(fixture.cwd);
  await page.getByRole('button', { name: 'Create chat' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled();
}
async function prompt(page: Page, text: string) { await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(text); await page.getByRole('button', { name: 'Send prompt' }).click(); }
async function selectText(locator: Locator, quote: string) {
  // Streamdown can finish a lazy diagram pass just after reconnect. Scroll and
  // set the DOM Selection in one synchronous DOM turn rather than retaining a
  // stale ElementHandle while Playwright waits for layout stability.
  await locator.evaluate((node, quote) => {
    node.scrollIntoView({ block: 'nearest' });
    (document.activeElement as HTMLElement | null)?.blur();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode as Text, start = text.data.indexOf(quote);
      if (start < 0) continue;
      (window as unknown as { annotatedNode: Text }).annotatedNode = text;
      window.getSelection()!.setBaseAndExtent(text, start, text, start + quote.length); return;
    }
    throw new Error('No text node containing quote');
  }, quote);
}
async function addAnnotation(page: Page, locator: Locator, quote: string, comment: string) {
  await selectText(locator, quote);
  await expect(page.getByRole('button', { name: 'Annotate selected text' })).toBeVisible();
  await page.getByRole('button', { name: 'Annotate selected text' }).click();
  await page.getByRole('textbox', { name: 'Comment', exact: true }).fill(comment);
  await page.getByRole('button', { name: 'Add annotation', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
async function loadAll(page: Page) {
  for (let i = 0; i < 10 && await page.getByRole('button', { name: 'Load earlier messages', exact: true }).count(); i++) {
    const count = await page.locator('[data-message]').count();
    await page.getByRole('button', { name: 'Load earlier messages', exact: true }).click();
    await expect.poll(() => page.locator('[data-message]').count()).toBeGreaterThan(count);
  }
}

test('right-pane context is inferred and code/diagram bookmarks toggle from either surface', async ({ page }) => {
  await connect(page); await createChat(page); await prompt(page, 'Focus only on the browser UI. Do not edit any files. Assume tests are local. rich');
  await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeVisible();
  const pane = page.locator('.right-pane');
  await expect(pane).toHaveCount(0);
  const paneToggle = page.getByRole('button', { name: 'Open conversation details' });
  await expect(paneToggle).toHaveAttribute('aria-expanded', 'false');
  await paneToggle.click();
  await expect(pane).toBeVisible();
  const context = page.locator('.right-pane-section').filter({ hasText: 'Context' });
  const bookmarks = page.locator('.right-pane-section').filter({ hasText: 'Bookmarks' });
  await expect(context).toHaveAttribute('open', '');
  await expect(bookmarks).toHaveAttribute('open', '');
  await expect(context).toContainText('Focus only on the browser UI.');
  await expect(context).toContainText('Do not edit any files.');
  await expect(context).toContainText('Assume tests are local.');
  const codeBookmark = page.getByRole('button', { name: 'Bookmark code block' }).first();
  await expect(codeBookmark).toBeVisible();
  await codeBookmark.click();
  await expect(page.getByRole('button', { name: 'Remove code block' }).first()).toBeVisible();
  await expect(bookmarks.locator('.bookmark-list')).toHaveCount(1);
  await bookmarks.getByRole('button', { name: /Remove bookmark:/ }).click();
  await expect(bookmarks.locator('.bookmark-list')).toHaveCount(0);
  await pane.getByRole('button', { name: 'Close conversation details' }).click();
  await expect(pane).toHaveCount(0);
});

test('folders reorder, nest, reject cycles and keep Unsorted as a normal destination', async ({ page }) => {
  await connect(page); await createChat(page); await prompt(page, 'thinking-live');
  await expect(page.getByText('Folders', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh sessions', exact: true })).toHaveCount(0);
  const newChat = (await page.getByRole('button', { name: 'New chat', exact: true }).boundingBox())!;
  const newFolder = (await page.getByRole('button', { name: 'New folder', exact: true }).boundingBox())!;
  expect(newFolder.y).toBeGreaterThan(newChat.y);
  await expect(page.locator('.reasoning-preview')).toContainText('latest thought');
  const session = app.agent.view.state!.sessionFile!, id = app.agent.view.state!.sessionId;
  for (const name of ['Work', 'Personal']) {
    await page.getByRole('button', { name: 'New folder', exact: true }).click(); await page.getByRole('textbox', { name: 'Folder name' }).fill(name); await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  const workId = app.metadata.get().groups.find(f => f.name === 'Work')!.id, personalId = app.metadata.get().groups.find(f => f.name === 'Personal')!.id;
  const work = page.locator(`section[data-folder-id="${workId}"]`), personal = page.locator(`section[data-folder-id="${personalId}"]`);
  await page.getByRole('button', { name: 'Personal', exact: true }).dragTo(work.locator(':scope > .folder-header'), { targetPosition: { x: 55, y: 2 } });
  await expect.poll(() => app.metadata.get().groups.filter(f => !f.parentId).map(f => f.id).indexOf(personalId) < app.metadata.get().groups.filter(f => !f.parentId).map(f => f.id).indexOf(workId)).toBe(true);
  await page.getByRole('button', { name: 'Work', exact: true }).dragTo(personal.locator(':scope > .folder-header'), { targetPosition: { x: 70, y: 18 } });
  await expect.poll(() => app.metadata.get().groups.find(f => f.id === workId)!.parentId).toBe(personalId);
  await page.getByLabel('Options for folder Work', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /New subfolder|Move folder/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  await page.getByRole('textbox', { name: 'Folder name' }).fill('Drafts'); await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Drafts', exact: true }).dragTo(work.locator(':scope > .folder-header'), { targetPosition: { x: 55, y: 18 } });
  await expect.poll(() => app.metadata.get().groups.find(f => f.name === 'Drafts')?.parentId).toBe(workId);
  const draftsId = app.metadata.get().groups.find(f => f.name === 'Drafts')!.id;
  await page.locator('.session-row[aria-current="page"]').dragTo(page.locator(`section[data-folder-id="${draftsId}"] > .folder-header`));
  await expect.poll(() => app.metadata.get().sessionGroups[session]).toBe(draftsId);
  expect(app.agent.view.state!.sessionId).toBe(id); expect(app.agent.view.transcript.busy).toBe(true);
  const invalid = app.metadata.get();
  const rejected = await page.request.post(`${app.url}/api/ui`, { headers: { Origin: app.url, 'X-Canvas-Request': '1' }, data: { ...invalid, groups: invalid.groups.map(f => f.id === personalId ? { ...f, parentId: draftsId } : f) } });
  expect(rejected.status()).toBe(400);
  await page.reload();
  await expect(page.locator(`section[data-folder-id="${draftsId}"] .session-row`)).toHaveAttribute('aria-current', 'page');
  expect(app.agent.view.transcript.busy).toBe(true);
  const unsorted = page.locator(`section[data-folder-id="${UNSORTED}"]`);
  await page.locator('.session-row[aria-current="page"]').dragTo(unsorted.locator(':scope > .folder-header'));
  await expect.poll(() => app.metadata.get().sessionGroups[session]).toBe(UNSORTED);
  await expect(unsorted.locator('.folder-toggle')).toContainText('Unsorted');
  fixture.releaseThoughts(); await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await page.getByLabel('Options for folder Personal', { exact: true }).click(); await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByLabel('Options for folder Work', { exact: true }).click(); await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByLabel('Options for folder Drafts', { exact: true }).click(); await page.getByRole('button', { name: 'Remove', exact: true }).click();
});

test('latest reasoning streams in place; completed reasoning and tools fold into one work log', async ({ page }) => {
  await connect(page); await createChat(page); await prompt(page, 'thinking-live');
  const preview = page.locator('.reasoning-preview');
  await expect(preview).toBeVisible(); await expect(preview).toContainText('latest thought');
  const retained = await preview.elementHandle();
  fixture.extendThought('Now checking the next part of the same thought.');
  await expect(preview).toContainText('next part of the same thought');
  expect(await preview.evaluate((node, retained) => node === retained, retained)).toBe(true);
  await expect(page.locator('.work-log-toggle')).toHaveText(/Working for/);
  await page.screenshot({ path: '.reference/canvas-thinking-live.png', animations: 'disabled' });
  fixture.releaseThoughts();
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(preview).toHaveCount(0);
  await expect(page.locator('.work-log-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.assistant .answer-block')).toContainText('Finished thinking.');
  await page.locator('.work-log-toggle').click();
  const detailedThought = page.locator('.reasoning-item .markdown');
  await expect(detailedThought).toContainText('latest thought');
  await page.locator('.work-log-toggle').click();
  await expect(detailedThought).toHaveCount(0);
});

test('session indicators distinguish working, unseen completion, and a read completion across reload', async ({ page }) => {
  // Headless Chromium reports focus for every target. Exercise the document's
  // focus contract explicitly, including reload, rather than depend on OS focus.
  await page.addInitScript(() => {
    let focused = sessionStorage.getItem('canvas.test.focus') !== 'false';
    Object.defineProperty(document, 'hasFocus', { value: () => focused });
    (window as unknown as { setCanvasFocus: (value: boolean) => void }).setCanvasFocus = value => { focused = value; sessionStorage.setItem('canvas.test.focus', String(value)); window.dispatchEvent(new Event(value ? 'focus' : 'blur')); };
  });
  await connect(page); await createChat(page); await prompt(page, 'thinking-live');
  const path = app.agent.view.state!.sessionFile!;
  const indicator = page.locator('.session-row[aria-current="page"] .session-indicator');
  await expect(indicator).toHaveAttribute('aria-label', 'Working');
  await page.evaluate(() => (window as unknown as { setCanvasFocus: (value: boolean) => void }).setCanvasFocus(false));
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
  fixture.releaseThoughts();
  await expect(indicator).toHaveAttribute('aria-label', 'Finished · unread');
  expect(app.metadata.get().sessionActivity![path].read).toBe(0);
  await page.reload(); await expect(indicator).toHaveAttribute('aria-label', 'Finished · unread');
  await page.evaluate(() => (window as unknown as { setCanvasFocus: (value: boolean) => void }).setCanvasFocus(true));
  await expect(indicator).toHaveAttribute('aria-label', 'Finished · read');
  await expect.poll(() => { const value = app.metadata.get().sessionActivity![path]; return value.read === value.completed; }).toBe(true);
});

test('a foreground reader anchored in older history keeps a new completion unread', async ({ page }) => {
  const history = seedHistory(fixture.cwd);
  await connect(page); await page.locator(`.session-row[data-session-path=${JSON.stringify(history.path)}]`).click();
  await expect(page.getByRole('heading', { name: 'History reply 79', exact: true })).toBeVisible();
  await prompt(page, 'thinking-live'); await expect(page.locator('.reasoning-preview')).toBeVisible();
  await page.locator('.conversation').evaluate(node => { node.scrollTop = 80; });
  fixture.releaseThoughts();
  const indicator = page.locator('.session-row[aria-current="page"] .session-indicator');
  await expect(indicator).toHaveAttribute('aria-label', 'Finished · unread');
  await expect.poll(() => page.locator('.conversation').evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeGreaterThan(100);
  await page.locator('.conversation').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(indicator).toHaveAttribute('aria-label', 'Finished · read');
});

test('conversation follows the latest output while it is at the bottom', async ({ page }) => {
  await connect(page); await createChat(page); await prompt(page, 'thinking-live');
  const conversation = page.locator('.conversation');
  await expect.poll(() => conversation.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);
  fixture.extendThought('More live output.\n'.repeat(180));
  await expect(page.locator('.reasoning-preview')).toContainText('More live output.');
  await expect.poll(() => conversation.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);
  fixture.releaseThoughts();
  await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeVisible();
  await expect.poll(() => conversation.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);
});

test('clipboard images preview, remove, reach Pi, and remain in the native session', async ({ page }) => {
  await connect(page); await createChat(page);
  const requestsBeforePaste = fixture.requests.length;
  const paste = () => page.getByRole('textbox', { name: 'Prompt', exact: true }).evaluate((node, png) => {
    const data = new DataTransfer(); data.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'pasted.png', { type: 'image/png' }));
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData: data }));
  }, testPng);
  await paste(); await expect(page.locator('.attachment img')).toBeVisible();
  expect(await page.locator('.attachment img').evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(16);
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeDisabled();
  await page.getByRole('button', { name: 'Remove image pasted.png' }).click(); await expect(page.locator('.attachment')).toHaveCount(0);
  await paste(); await expect(page.locator('.attachment img')).toBeVisible();
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption({ label: 'Text-only test model' });
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Look at this pasted picture.');
  await expect(page.locator('.attachment-warning')).toContainText('does not accept images');
  await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeDisabled();
  expect(fixture.requests).toHaveLength(requestsBeforePaste);
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption({ label: 'Local test model' });
  await expect(page.locator('.attachment-warning')).toHaveCount(0);
  await prompt(page, 'Look at this pasted picture.');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(page.locator('.attachment')).toHaveCount(0);
  await expect(page.locator('.message.user .message-image')).toBeVisible();
  const saved = SessionManager.open(app.agent.view.state!.sessionFile!).buildSessionContext().messages;
  expect(saved.some(m => m.role === 'user' && Array.isArray(m.content) && m.content.some(b => b.type === 'image'))).toBe(true);
  await page.reload(); await expect(page.locator('.message.user .message-image')).toBeVisible();
});

test('annotations highlight without DOM replacements, hover, scroll, persist, delete and send without draft text', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await connect(page); await createChat(page); await prompt(page, 'rich');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  const sentence = page.locator('.assistant p').filter({ hasText: 'Select a word in this sentence.' });
  await addAnnotation(page, sentence, 'word in this sentence', 'Use simpler wording.');
  await expect(page.locator('.annotation-card')).toHaveCount(1);
  expect(await sentence.evaluate(node => node.firstChild === (window as unknown as { annotatedNode: Text }).annotatedNode)).toBe(true);
  expect(await page.evaluate(() => CSS.highlights.get('canvas-annotations')?.size)).toBe(1);
  await expect(page.locator('.conversation mark')).toHaveCount(0);
  const rect = await page.evaluate(() => { const range = [...CSS.highlights.get('canvas-annotations')!][0] as Range; const r = range.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await page.mouse.move(rect.x, rect.y);
  await expect(page.getByRole('tooltip')).toHaveText('Use simpler wording.');
  await page.locator('.conversation').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.locator('.annotation-jump').click();
  await expect.poll(async () => { const r = (await sentence.boundingBox())!, c = (await page.locator('.conversation').boundingBox())!; return r.y >= c.y && r.y < c.y + c.height; }).toBe(true);
  await page.reload(); await expect(page.locator('.annotation-card')).toContainText('Use simpler wording.');
  await page.locator('.annotation-jump').click();
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('canvas-annotations')?.size ?? 0)).toBe(1);
  const second = page.locator('[data-streamdown="code-block-body"]');
  await expect(second.locator('span[style]').first()).toBeAttached();
  await addAnnotation(page, second, 'canvas', 'Keep this detail.');
  await expect(page.locator('.annotation-card')).toHaveCount(2);
  await page.getByRole('button', { name: 'Delete annotation 1' }).click();
  await expect(page.locator('.annotation-card')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('canvas-annotations')?.size ?? 0)).toBe(1);
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeEnabled();
  await expect(page.locator('[data-streamdown="mermaid"] svg')).toBeAttached();
  await page.screenshot({ path: '.reference/canvas-annotations.png', animations: 'disabled' });
  await page.getByRole('button', { name: 'Send prompt' }).click();
  await expect(page.locator('.annotation-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  expect(JSON.stringify(fixture.requests.at(-1))).toContain('Keep this detail.');
  expect(JSON.stringify(fixture.requests.at(-1))).toContain('canvas');
  expect(JSON.stringify(fixture.requests.at(-1))).not.toContain('Use simpler wording.');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('an annotation jump loads its older source after a recent-first reconnect', async ({ page }) => {
  const history = seedHistory(fixture.cwd);
  await connect(page); await page.locator(`.session-row[data-session-path=${JSON.stringify(history.path)}]`).click();
  await expect(page.getByRole('heading', { name: 'History reply 79', exact: true })).toBeVisible();
  await loadAll(page);
  const source = page.locator('.assistant p').filter({ hasText: 'Saved reply number 0.' });
  await addAnnotation(page, source, 'Saved reply number 0.', 'Check the very first reply.');
  await page.reload();
  await expect(page.locator('.annotation-card')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'History reply 0', exact: true })).toHaveCount(0);
  await page.locator('.annotation-jump').click();
  await expect(page.getByRole('heading', { name: 'History reply 0', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => CSS.highlights.get('canvas-annotations')?.size ?? 0)).toBe(1);
  await page.getByRole('button', { name: 'Delete annotation 1' }).click();
});

test('saved nested calls disclose missing output and keep the annotation sendable', async ({ page }) => {
  await connect(page); await createChat(page); await prompt(page, 'nested-tools');
  await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeVisible();
  const original = app.agent.view.state!;
  await page.locator('.work-log-toggle').click();
  const root = page.locator('.tool-block').filter({ has: page.locator('.tool-hint', { hasText: 'fixture_nested' }) }).first();
  await root.locator(':scope > summary').click();
  const child = root.locator('.nested-tools .tool-block').first(); await child.locator(':scope > summary').click();
  await addAnnotation(page, child.locator('.tool-output'), 'native-tool-result', 'Keep this nested result.');
  await createChat(page);
  await page.locator(`.session-row[data-session-path=${JSON.stringify(original.sessionFile)}]`).click();
  await expect(page.locator('.annotation-card')).toHaveCount(1);
  await page.locator('.annotation-jump').click();
  await expect(page.locator('.tool-history-note').filter({ hasText: 'not its full output' }).first()).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('not retained');
  await expect(page.locator('.annotation-card')).toContainText('native-tool-result');
  await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Send prompt', exact: true }).click();
  await expect.poll(() => JSON.stringify(fixture.requests.at(-1))).toContain('Keep this nested result.');
});

test('very old user prompts rewrite into native branches; Pi replies only offer copy', async ({ page }) => {
  const history = seedHistory(fixture.cwd);
  const original = await readFile(history.path, 'utf8');
  await connect(page); await page.locator(`.session-row[data-session-path=${JSON.stringify(history.path)}]`).click();
  await expect(page.getByRole('heading', { name: 'History reply 79', exact: true })).toBeVisible();
  await loadAll(page);
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Keep the original draft.');
  const first = page.locator('.message.user').filter({ hasText: 'History prompt 0' });
  await first.hover(); await first.getByRole('button', { name: 'Rewrite message', exact: true }).click();
  await page.getByRole('textbox', { name: 'Replacement text' }).fill('Edited from the very first prompt.');
  await page.getByRole('button', { name: 'Fork and send' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  expect(app.agent.view.state!.sessionFile).not.toBe(history.path);
  expect(await readFile(history.path, 'utf8')).toBe(original);
  await expect(page.locator('.message.user')).toContainText('Edited from the very first prompt.');
  const branch = app.agent.view.state!.sessionFile!;
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue('');
  await page.locator(`.session-row[data-session-path=${JSON.stringify(history.path)}]`).click();
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue('Keep the original draft.');
  await page.locator(`.session-row[data-session-path=${JSON.stringify(branch)}]`).click();
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue('');
  const response = page.locator('.message.assistant').last();
  await response.hover();
  await expect(response.getByRole('button', { name: 'Rewrite message', exact: true })).toHaveCount(0);
  const copy = response.locator('.assistant-actions button');
  await expect(copy).toHaveAttribute('aria-label', 'Copy message');
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { (window as unknown as { copied: string }).copied = text; } } }); });
  await copy.click();
  await expect(copy).toHaveAttribute('aria-label', 'Copied');
  expect(await page.evaluate(() => (window as unknown as { copied?: string }).copied)).toContain('Canvas ready.');
  expect(await readFile(history.path, 'utf8')).toBe(original);
});

test('messages steer a running Pi response, survive reconnect, and stop clears the native queue', async ({ page }) => {
  await connect(page); await createChat(page); await prompt(page, 'thinking-live');
  await expect(page.locator('.reasoning-preview')).toBeVisible();
  const calls = fixture.requests.length;
  const textbox = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await textbox.fill('Give me a brief summary instead.');
  await expect(page.getByRole('button', { name: 'Steer response', exact: true })).toBeEnabled();
  await page.route('**/api/command', route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Try steering again.' }) }), { times: 1 });
  await page.getByRole('button', { name: 'Steer response', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Try steering again.');
  await expect(textbox).toHaveValue('Give me a brief summary instead.');
  await textbox.press('Enter');
  await expect(textbox).toHaveValue('');
  await expect(page.locator('.queue-status')).toHaveText('1 queued');
  const queued = page.getByLabel('Restore queued steering message', { exact: true });
  await expect(queued).toContainText('Give me a brief summary instead.');
  await queued.click();
  await expect(textbox).toHaveValue('Give me a brief summary instead.');
  await expect(page.locator('.queue-status')).toHaveCount(0);
  await expect(queued).toHaveCount(0);
  await page.getByRole('button', { name: 'Steer response', exact: true }).click();
  await expect(textbox).toHaveValue('');
  await expect(page.locator('.queue-status')).toHaveText('1 queued');
  await expect(page.getByRole('button', { name: 'Interrupt generation', exact: true })).toBeEnabled();
  expect(fixture.requests.length).toBe(calls);
  await page.reload(); await expect(page.locator('.queue-status')).toHaveText('1 queued');
  fixture.releaseThoughts();
  await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeVisible();
  await expect(page.locator('.message.user').last()).toContainText('Give me a brief summary instead.');
  await expect(page.locator('.queue-status')).toHaveCount(0);
  expect(JSON.stringify(fixture.requests.at(-1))).toContain('Give me a brief summary instead.');
  expect(app.agent.view.transcript.messages.some(m => m.role === 'assistant' && m.stopReason === 'aborted')).toBe(false);
  await prompt(page, 'thinking-live'); await expect(page.locator('.reasoning-preview')).toBeVisible();
  await textbox.fill('This queued instruction should be cleared.');
  await page.getByRole('button', { name: 'Steer response', exact: true }).click();
  await expect(page.locator('.queue-status')).toHaveText('1 queued');
  const beforeStop = fixture.requests.length;
  await page.getByRole('button', { name: 'Interrupt generation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeVisible();
  await expect(page.locator('.queue-status')).toHaveCount(0);
  expect(fixture.requests.length).toBe(beforeStop);
  expect(app.agent.view.transcript.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('This queued instruction should be cleared.'))).toBe(false);
});

test('desktop sizing matches the reference scale without zooming or restoring page overflow', async ({ page }) => {
  await connect(page); await createChat(page); await prompt(page, 'rich'); await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(page.locator('.message.assistant').last()).toHaveCSS('font-size', '16px');
  await expect(page.locator('.message.user').last()).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await expect(page.locator('.message.assistant').last().getByRole('button', { name: 'Copy message', exact: true })).toBeVisible();
  await expect(page.locator('.message.assistant').last().getByRole('button', { name: 'Rewrite message', exact: true })).toHaveCount(0);
  await expect(page.locator('.session-row').first()).toHaveCSS('font-size', '14px');
  await expect(page.locator('.sidebar')).toHaveCSS('width', '284px');
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveCSS('font-size', '16px');
  expect(await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, viewport: innerHeight }))).toEqual({ width: 1360, height: 900, viewport: 900 });
  await expect(page.locator('[data-streamdown="mermaid"] svg')).toBeAttached();
  await page.screenshot({ path: '.reference/canvas-larger-layout.png', animations: 'disabled' });
});
