import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('private notes stay local and follow the chat across switching and reload', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const first = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    const notes = pane.getByRole('textbox', { name: 'Private notes' });
    await expect(pane.locator('details > summary').last()).toHaveText('Notes');
    const privateText = 'Private fixture note\nDo not edit any files.';
    const networkBodies: string[] = [];
    page.on('request', request => { if (request.postData()) networkBodies.push(request.postData()!); });
    await notes.fill(privateText);
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue('');
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A regular prompt');
    await page.getByRole('button', { name: 'Send prompt', exact: true }).click();
    await expect(page.getByLabel('Conversation', { exact: true }).getByText('Fixture reply: A regular prompt')).toBeVisible();
    expect(networkBodies.join('\n')).not.toContain('Private fixture note');
    expect(JSON.stringify(fixture.requests)).not.toContain('Private fixture note');
    expect(app.metadata.get().sessionContexts[first] ?? []).toEqual([]);

    await app.agent.open({ cwd: fixture.cwd });
    await expect(notes).toHaveValue('');
    await notes.fill('Other conversation note');
    await app.agent.open({ path: first });
    await expect(notes).toHaveValue(privateText);
    await page.reload();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(notes).toHaveValue(privateText);
    await notes.clear();
    await page.reload();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(notes).toHaveValue('');
  } finally {
    await app.close();
    await fixture.close();
  }
});
