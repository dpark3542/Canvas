import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('submitted notes and drafts stay local and follow their chat across reload', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const first = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await page.goto(`${app.url}/#${app.token}`);
    const legacy = 'Older private note';
    await page.evaluate(({ id, text }) => localStorage.setItem(`canvas.notes.${id}`, text), { id: first, text: legacy });
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    const draft = pane.getByRole('textbox', { name: 'Private notes' });
    const notes = pane.getByRole('list', { name: 'Saved notes' }).getByRole('listitem');
    await expect(pane.locator('details > summary')).toHaveText(['Notes', 'Bookmarks', 'Context']);
    const sections = pane.locator('details');
    await expect(sections.nth(0)).toHaveJSProperty('open', true);
    await expect(sections.nth(1)).toHaveJSProperty('open', true);
    await expect(sections.nth(2)).toHaveJSProperty('open', false);
    await expect(draft).not.toHaveAttribute('placeholder');
    await expect(pane.locator('details').nth(1)).toHaveText('Bookmarks');
    await expect(pane.locator('details').nth(2)).toHaveText('Context');
    await expect(notes).toHaveText([legacy]);
    await expect(draft).toHaveValue('');
    const privateText = 'Private fixture note\nDo not edit any files.';
    const networkBodies: string[] = [];
    page.on('request', request => { if (request.postData()) networkBodies.push(request.postData()!); });
    await draft.fill('Private fixture note');
    await draft.press('End');
    await draft.press('Shift+Enter');
    await draft.pressSequentially('Do not edit any files.');
    await expect(draft).toHaveValue(privateText);
    await expect(notes).toHaveCount(1);
    await draft.press('Enter');
    await expect(draft).toHaveValue('');
    await expect(notes).toHaveText([legacy, privateText]);
    await draft.fill('Another separate note');
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith('canvas.notes.list.')) {
          Storage.prototype.setItem = write;
          throw new DOMException('Note list full', 'QuotaExceededError');
        }
        write.call(this, key, value);
      };
    });
    const add = pane.getByRole('button', { name: 'Add note' });
    await add.click();
    await expect(pane.getByRole('alert')).toHaveText('Couldn’t save notes.');
    await expect(draft).toHaveValue('Another separate note');
    await expect(notes).toHaveText([legacy, privateText]);
    expect(await page.evaluate(id => localStorage.getItem(`canvas.notes.draft.${id}`), first)).toBe('Another separate note');
    await add.click();
    await expect(notes).toHaveText([legacy, privateText, 'Another separate note']);
    await draft.fill('Unsent local draft');
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue('');
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A regular prompt');
    await page.getByRole('button', { name: 'Send prompt', exact: true }).click();
    await expect(page.getByLabel('Conversation', { exact: true }).getByText('Fixture reply: A regular prompt')).toBeVisible();
    for (const value of [legacy, 'Private fixture note', 'Another separate note', 'Unsent local draft']) {
      expect(networkBodies.join('\n')).not.toContain(value);
      expect(JSON.stringify(fixture.requests)).not.toContain(value);
    }
    expect(app.metadata.get().sessionContexts[first] ?? []).toEqual([]);

    await app.agent.open({ cwd: fixture.cwd });
    await expect(draft).toHaveValue('');
    await expect(notes).toHaveCount(0);
    await draft.fill('Other conversation draft');
    await app.agent.open({ path: first });
    await expect(draft).toHaveValue('Unsent local draft');
    await expect(notes).toHaveText([legacy, privateText, 'Another separate note']);
    await page.reload();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(draft).toHaveValue('Unsent local draft');
    await expect(notes).toHaveText([legacy, privateText, 'Another separate note']);
    expect(await page.evaluate(id => localStorage.getItem(`canvas.notes.${id}`), first)).toBeNull();
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('empty Details sections show headings without instructional copy', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.metadata.update(value => ({ ...value, contextEnabled: true }));
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    await expect(pane.locator('details')).toHaveText(['Notes', 'Bookmarks', 'Context']);
    await expect(pane.getByRole('textbox')).toHaveCount(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('notes share chat Markdown and math, leave diagrams as source, and can be deleted', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const input = page.getByRole('textbox', { name: 'Private notes' });
    const add = page.getByRole('button', { name: 'Add note' });
    await expect(add).toBeDisabled();
    await expect(add).toHaveCSS('opacity', '1');
    await input.fill([
      '**A formula** with $x^2$.', '',
      '| Name | Value |', '| --- | --- |', '| n | 4 |', '',
      '```js', 'const n = 4;', '```', '',
      '```mermaid', 'flowchart LR', '  A --> B', '```',
    ].join('\n'));
    await add.hover();
    await expect(add).toHaveCSS('opacity', '1');
    await add.click();
    const notes = page.getByRole('list', { name: 'Saved notes' }).getByRole('listitem');
    await expect(notes.first().locator('[data-streamdown="strong"]')).toHaveText('A formula');
    await expect(notes.first().locator('[data-streamdown="strong"]')).toHaveCSS('font-weight', '600');
    await expect(notes.first().locator('.katex')).toBeVisible();
    await expect(notes.first().getByRole('table').getByRole('cell', { name: '4' })).toBeVisible();
    await expect(notes.first().locator('[data-streamdown="code-block-body"]').first()).toContainText('const n = 4;');
    await expect(notes.first()).toContainText('flowchart LR');
    await expect(notes.first().locator('[data-streamdown="mermaid-block"]')).toHaveCount(0);
    await input.fill('Keep this note.');
    await input.press('Enter');
    await input.fill('Keep this draft.');
    await notes.first().getByRole('button', { name: 'Delete note' }).click();
    await expect(notes).toHaveCount(1);
    await expect(notes.first()).toHaveText('Keep this note.');
    await expect(input).toHaveValue('Keep this draft.');
    await page.reload();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(notes).toHaveCount(1);
    await expect(notes.first()).toHaveText('Keep this note.');
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('edits one saved note in place, preserves Markdown and keeps the add draft untouched', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const details = page.getByRole('button', { name: 'Open conversation details' });
    await details.click();
    const input = page.getByRole('textbox', { name: 'Private notes' });
    const notes = page.getByRole('list', { name: 'Saved notes' }).getByRole('listitem');
    await input.fill('Number of edges: $m$.');
    await input.press('Enter');
    await input.fill('A different saved note');
    await input.press('Enter');
    await input.fill('Unsubmitted note');
    await notes.first().getByRole('button', { name: 'Edit note', exact: true }).click();
    const edit = page.getByRole('textbox', { name: 'Edit note' });
    await expect(edit).toBeFocused();
    await expect(edit).toHaveValue('Number of edges: $m$.');
    await edit.fill('**Updated**: $m+1$.');
    await edit.press('Shift+Enter');
    await expect(edit).toHaveValue('**Updated**: $m+1$.\n');
    await page.reload();
    await details.click();
    await expect(edit).toHaveValue('**Updated**: $m+1$.\n');
    await edit.press('Enter');
    await expect(edit).toHaveCount(0);
    await expect(notes.first().locator('[data-streamdown="strong"]')).toHaveText('Updated');
    await expect(notes.first().locator('.katex')).toBeVisible();
    await expect(notes).toHaveCount(2);
    await expect(notes.last()).toHaveText('A different saved note');
    await expect(input).toHaveValue('Unsubmitted note');
    await notes.first().getByRole('button', { name: 'Edit note', exact: true }).click();
    await edit.fill('Discard this edit.');
    await edit.press('Escape');
    await expect(notes.first()).toContainText('Updated');
    await page.reload();
    await details.click();
    await expect(edit).toHaveCount(0);
    await expect(notes.first()).toContainText('Updated');
  } finally {
    await app.close();
    await fixture.close();
  }
});
