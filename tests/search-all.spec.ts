import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('Double Shift previews only messages and jumps to a match in an earlier page', async ({ page }) => {
  const fixture = await createFixture();
  const first = fixture.codex.seedHistory(fixture.cwd, 1);
  const target = fixture.codex.seedHistory(fixture.otherCwd, 62, 'large-tool');
  const archived = fixture.codex.seedHistory(fixture.otherCwd, 20);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.rename(target.path, 'Search fixture title');
    await app.metadata.update(metadata => ({
      ...metadata, groups: [...metadata.groups, { id: 'search-folder', name: 'Research', collapsed: true }],
      sessionGroups: { [target.path]: 'search-folder' }, archivedSessions: [archived.path],
    }));
    await app.agent.open({ path: first.path });
    await page.goto(`${app.url}/#${app.token}`);
    const transcript = page.getByLabel('Conversation', { exact: true });
    await expect(transcript.getByText('History reply 0', { exact: true })).toBeVisible();
    await page.keyboard.press('Shift+a');
    await page.keyboard.press('Shift');
    await expect(page.getByRole('dialog', { name: 'Search All' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift');
    await page.keyboard.press('Shift');
    const dialog = page.getByRole('dialog', { name: 'Search All' });
    const query = dialog.getByRole('combobox');
    await expect(query).toBeFocused();
    await expect(dialog.getByRole('option')).toHaveCount(0);
    for (const nonMessage of ['Search fixture title', 'Research', 'Large fixture output', 'fixture-command', '.*']) {
      await query.fill(nonMessage);
      await expect(dialog.getByText('No results', { exact: true })).toBeVisible();
    }

    await query.fill('hIsToRy');
    const user = dialog.locator('[data-role="user"]').first();
    const agent = dialog.locator('[data-role="assistant"]').first();
    await expect(user.locator('.search-message-bubble')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    await expect(agent.locator('.search-message-bubble')).toHaveCSS('background-color', 'rgb(243, 243, 243)');
    await expect(user.locator('mark')).toHaveText('History');
    await expect(agent.locator('mark')).toHaveText('History');
    await query.press('ArrowDown');
    await expect(dialog.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');

    await query.fill('History reply 61');
    const preview = dialog.getByRole('region', { name: 'Result preview' });
    await dialog.getByRole('option').click();
    await expect(preview.getByText('A short paragraph in the latest reply.', { exact: true })).toHaveCount(12);
    expect(app.agent.view.state?.sessionId).toBe(first.path);
    await preview.getByRole('button', { name: 'Back to results' }).click();
    await expect(query).toHaveValue('History reply 61');
    await expect(query).toBeFocused();

    await query.fill('HiStOrY   RePlY 13');
    const option = dialog.getByRole('option');
    await expect(option).toHaveCount(1);
    await expect(option).toContainText('Research / Search fixture title');
    await expect(option.locator('mark')).toHaveText('History reply 13');
    expect(app.agent.view.state?.sessionId).toBe(first.path);
    expect(fixture.requests.some(request => request.method === 'thread/resume' &&
      (request.params as { threadId?: string }).threadId === target.path)).toBe(false);
    await query.press('Enter');
    await expect(preview.getByText('History reply 13', { exact: true })).toBeVisible();
    expect(app.agent.view.state?.sessionId).toBe(first.path);
    await preview.getByRole('button', { name: 'Go to source' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(transcript.getByText('History reply 13', { exact: true })).toBeInViewport();
    expect(app.agent.view.state?.sessionId).toBe(target.path);
    await page.keyboard.press('Shift');
    await page.keyboard.press('Shift');
    await expect(dialog).toBeVisible();
    await page.mouse.click(4, 4);
    await expect(dialog).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});

test('Search All includes saved notes, Context, and bookmark labels without sending note contents', async ({ page }) => {
  const fixture = await createFixture();
  const first = fixture.codex.seedHistory(fixture.cwd, 1);
  const target = fixture.codex.seedHistory(fixture.otherCwd, 1);
  const archived = fixture.codex.seedHistory(fixture.cwd, 1);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const privateText = 'Notebook needle: private payload';
    const contextText = 'Do not edit files in the needle directory.';
    const bookmarkText = 'Needle diagram';
    await app.metadata.update(metadata => ({
      ...metadata, archivedSessions: [archived.path],
      contextEnabled: true,
      sessionContexts: { [target.path]: [{ id: 'guardrail', kind: 'guardrail', text: contextText }] },
      sessionBookmarks: { [target.path]: [{ id: 'diagram-key', kind: 'diagram', label: bookmarkText, updated: 1, source: 'opaque-marker' }] },
    }));
    await app.agent.rename(target.path, 'Research thread');
    await app.agent.open({ path: first.path });
    await page.setViewportSize({ width: 670, height: 800 });
    await page.goto(`${app.url}/#${app.token}`);
    await expect(page.getByText('History reply 0', { exact: true })).toBeVisible();
    await page.evaluate(({ target, archived, privateText }) => {
      localStorage.setItem(`canvas.notes.list.${target}`, JSON.stringify([{ id: 'saved', text: privateText }]));
      localStorage.setItem(`canvas.notes.draft.${target}`, 'Draft needle');
      localStorage.setItem(`canvas.notes.${archived}`, 'Archived needle');
    }, { target: target.id, archived: archived.id, privateText });

    const searchRequests: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/search') searchRequests.push(request.url() + (request.postData() ?? ''));
    });
    const dialog = page.getByRole('dialog', { name: 'Search All' });
    async function search(text: string) {
      await page.keyboard.press('Shift');
      await page.keyboard.press('Shift');
      await dialog.getByRole('combobox').fill(text);
    }
    await search('nEeDlE');
    const results = dialog.getByRole('option');
    await expect(results).toHaveCount(3);
    await expect(results.locator('mark')).toHaveText(['needle', 'needle', 'Needle']);
    await expect(results.filter({ hasText: privateText })).toContainText('Note');
    await expect(results.filter({ hasText: contextText })).toContainText('Context');
    await expect(results.filter({ hasText: bookmarkText })).toContainText('Bookmark');
    await expect(results.filter({ hasText: 'Research thread' })).toHaveCount(3);
    await expect.poll(() => searchRequests.length).toBeGreaterThan(0);
    expect(searchRequests.join('\n')).not.toContain('private');
    expect(app.agent.view.state?.sessionId).toBe(first.id);

    const preview = dialog.getByRole('region', { name: 'Result preview' });
    const go = preview.getByRole('button', { name: 'Go to source' });
    // Arrow navigation previews Context. Go to source opens the collapsed section.
    await dialog.getByRole('combobox').press('ArrowDown');
    await dialog.getByRole('combobox').press('Enter');
    await expect(preview.getByText(contextText, { exact: true })).toBeVisible();
    expect(app.agent.view.state?.sessionId).toBe(first.id);
    await go.click();
    await expect(dialog).toHaveCount(0);
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    await expect(pane.locator('[data-detail-kind="context"]')).toHaveJSProperty('open', true);
    await expect(pane.locator('[data-detail-id="guardrail"]')).toBeFocused();
    expect(app.agent.view.state?.sessionId).toBe(target.id);

    await search('needle diagram');
    await results.getByText(bookmarkText, { exact: true }).click();
    await expect(preview.getByText(bookmarkText, { exact: true })).toBeVisible();
    await go.click();
    await expect(pane.locator('[data-detail-id="diagram-key"]')).toBeFocused();

    // A native rewrite creates a new thread ID, but the note belongs to the
    // stable Canvas chat. Search from another chat so the active row can't mask it.
    await pane.getByRole('button', { name: 'Close conversation details' }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    const prompt = page.getByRole('article', { name: 'You message' }).filter({ hasText: 'History prompt 0' });
    await prompt.hover();
    await prompt.getByRole('button', { name: 'Rewrite message' }).click();
    const rewrite = page.getByRole('dialog', { name: 'Edit your message' });
    await rewrite.getByRole('textbox', { name: 'Message', exact: true }).fill('Revised fixture prompt');
    await rewrite.getByRole('button', { name: 'Save and send' }).click();
    await expect(page.getByText('Fixture reply: Revised fixture prompt', { exact: true })).toBeVisible();
    const chain = app.metadata.get().sessionVersions?.[target.path];
    expect(chain).toHaveLength(2);
    expect(chain?.at(-1)).not.toBe(target.id);
    const otherChat = page.locator(`[data-session-path="${first.path}"]`);
    await otherChat.click();
    await expect(otherChat).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('button', { name: 'Unsorted', exact: true })).toBeEnabled();

    await search('notebook needle');
    await dialog.getByRole('combobox').press('Enter');
    await expect(preview.getByText(privateText, { exact: true })).toBeVisible();
    await go.click();
    await expect(pane.locator('[data-detail-id="saved"]')).toBeFocused();
    await expect(pane.getByText(privateText, { exact: true })).toBeVisible();

    await search('opaque-marker');
    await expect(dialog.getByText('No results', { exact: true })).toBeVisible();
  } finally { await app.close(); await fixture.close(); }
});

test('imports local JSON dictionaries, matches their keys and values, and previews without changing chats', async ({ page }) => {
  const fixture = await createFixture();
  const first = fixture.codex.seedHistory(fixture.cwd, 1);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ path: first.path });
    await page.goto(`${app.url}/#${app.token}`);
    const dialog = page.getByRole('dialog', { name: 'Search All' });
    const query = dialog.getByRole('combobox');
    const preview = dialog.getByRole('region', { name: 'Result preview' });
    async function openSearch() {
      await expect(page.getByRole('button', { name: 'Unsorted', exact: true })).toBeEnabled();
      await page.keyboard.press('Shift');
      await page.keyboard.press('Shift');
      await expect(query).toBeFocused();
    }
    const outbound: string[] = [];
    page.on('request', request => { if (request.postData()) outbound.push(request.postData()!); });
    await openSearch();
    const importButton = dialog.getByRole('button', { name: 'Import JSON' });
    await expect(dialog.getByRole('button')).toHaveCount(1);
    const chooserEvent = page.waitForEvent('filechooser');
    await importButton.click();
    const chooser = await chooserEvent;
    await chooser.setFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"nested":{"not":"a string"}}') });
    await expect(dialog.getByRole('alert')).toContainText('every value must be a string');
    const text = 'Hazel marker\n' + 'Long private local value. '.repeat(12) + '\nLast line.';
    const nextChooserEvent = page.waitForEvent('filechooser');
    await importButton.click();
    const nextChooser = await nextChooserEvent;
    await nextChooser.setFiles({ name: 'notes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ 'Café key': text })) });
    await expect(dialog.getByRole('region', { name: 'Search sources' }).getByText('notes.json', { exact: true })).toBeVisible();
    await query.fill('café KEY');
    await expect(dialog.getByRole('region', { name: 'Search sources' })).toHaveCount(0);
    await expect(dialog.getByRole('option').locator('mark')).toHaveText('Café key');
    await query.press('Enter');
    await expect(preview.getByText('Café key', { exact: true })).toBeVisible();
    await expect(preview.locator('.search-preview-text')).toHaveJSProperty('textContent', text);
    await expect(preview.getByRole('button', { name: 'Go to source' })).toHaveCount(0);
    expect(app.agent.view.state?.sessionId).toBe(first.id);
    expect(outbound.join('\n')).not.toContain('Long private local value');
    await page.keyboard.press('Escape');
    await expect(query).toBeFocused();
    await expect(query).toHaveValue('café KEY');

    await page.reload();
    await openSearch();
    await query.fill('HAZEL MARKER');
    await expect(dialog.getByRole('option').locator('mark')).toHaveText('Hazel marker');
    await query.clear();
    await dialog.getByRole('button', { name: 'Remove notes.json' }).click();
    await expect(dialog.getByRole('region', { name: 'Search sources' })).toHaveCount(0);
    await query.fill('HAZEL MARKER');
    await expect(dialog.getByText('No results', { exact: true })).toBeVisible();
  } finally { await app.close(); await fixture.close(); }
});
