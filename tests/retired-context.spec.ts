import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { MetadataStore } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';

test('legacy Context is absent from Settings, Details and Search All while Notes remain available', async ({ page }) => {
  const fixture = await createFixture();
  const chat = fixture.codex.seedHistory(fixture.cwd, 1);
  const dataDir = join(fixture.root, 'ui');
  const metadata = new MetadataStore(join(dataDir, 'ui.json'));
  await metadata.update(value => ({ ...value, notePolishEnabled: false }));
  await writeFile(metadata.path, JSON.stringify({ ...metadata.get(), contextEnabled: true,
    sessionContexts: { [chat.path]: [{ id: 'old', kind: 'assumption', text: 'Assume retirementneedle.' }] }
  }));
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ path: chat.path });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings.getByRole('switch', { name: 'Context', exact: true })).toHaveCount(0);
    await expect(settings.getByRole('switch', { name: 'Auto polish notes', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    await expect(pane.locator('details > summary')).toHaveText(['Notes', 'Bookmarks']);
    const note = pane.getByRole('textbox', { name: 'Private notes' });
    await note.fill('A saved private note');
    await note.press('Enter');
    await expect(pane.getByText('A saved private note', { exact: true })).toBeVisible();
    await page.keyboard.press('Shift'); await page.keyboard.press('Shift');
    const search = page.getByRole('dialog', { name: 'Search All' });
    await search.getByRole('combobox').fill('retirementneedle');
    await expect(search.getByText('No results', { exact: true })).toBeVisible();
    await search.getByRole('combobox').fill('saved private note');
    await expect(search.getByRole('option')).toHaveCount(1);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
