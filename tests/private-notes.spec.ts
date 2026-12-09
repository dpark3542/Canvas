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
