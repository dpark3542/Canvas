import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('Double Shift searches other folders and jumps to a match in an earlier page', async ({ page }) => {
  const fixture = await createFixture();
  const first = fixture.codex.seedHistory(fixture.cwd, 1);
  const target = fixture.codex.seedHistory(fixture.otherCwd, 62);
  const archived = fixture.codex.seedHistory(fixture.otherCwd, 20);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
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
    await query.fill('HiStOrY RePlY 13');
    const option = dialog.getByRole('option');
    await expect(option).toHaveCount(1);
    await expect(option).toContainText('Research');
    await expect(option).toContainText('History reply 13');
    expect(app.agent.view.state?.sessionId).toBe(first.path);
    expect(fixture.requests.some(request => request.method === 'thread/resume' &&
      (request.params as { threadId?: string }).threadId === target.path)).toBe(false);
    await query.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(transcript.getByText('History reply 13', { exact: true })).toBeInViewport();
    expect(app.agent.view.state?.sessionId).toBe(target.path);
  } finally { await app.close(); await fixture.close(); }
});
