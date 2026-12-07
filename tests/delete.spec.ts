import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('deletes from the menu without confirmation and preserves folder contents', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    const keep = seedHistory(fixture.codex, fixture.cwd, 1).path;
    const remove = seedHistory(fixture.codex, fixture.cwd, 1).path;
    await app.agent.rename(keep, 'Keep this chat');
    await app.agent.rename(remove, 'Delete this chat');
    await app.agent.open({ path: remove });
    await app.metadata.update(metadata => ({
      ...metadata,
      groups: [...metadata.groups, { id: 'projects', name: 'Projects', collapsed: false }, { id: 'notes', name: 'Notes', collapsed: false, parentId: 'projects' }],
      sessionGroups: { ...metadata.sessionGroups, [keep]: 'projects' },
    }));

    await page.goto(`${app.url}/#${app.token}`);
    const row = page.getByRole('button', { name: /^Delete this chat Finished/ });
    await expect(row).toBeVisible();
    await page.getByLabel('Options for Delete this chat', { exact: true }).click();
    await page.getByRole('button', { name: 'Delete chat permanently', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeEditable();
    expect(app.agent.snapshot().state).toBeNull();
    expect(fixture.requests.filter(request => request.method === 'thread/delete')).toEqual([{ method: 'thread/delete', params: { threadId: remove } }]);

    await page.getByLabel('Options for folder Projects', { exact: true }).click();
    await page.getByRole('button', { name: 'Delete folder', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const sidebar = page.getByRole('navigation', { name: 'Sessions' });
    await expect(sidebar.getByRole('region', { name: 'Folder Projects' })).toHaveCount(0);
    await expect(sidebar.locator(':scope > section[aria-label="Folder Notes"]')).toBeVisible();
    const kept = sidebar.getByRole('region', { name: 'Folder Unsorted' }).getByRole('button', { name: /^Keep this chat Finished/ });
    await expect(kept).toBeVisible();
    await page.reload();
    await expect(kept).toBeVisible();
    await expect(row).toHaveCount(0);
    expect(fixture.requests.filter(request => request.method === 'thread/delete')).toHaveLength(1);
  } finally {
    await app.close();
    await fixture.close();
  }
});
