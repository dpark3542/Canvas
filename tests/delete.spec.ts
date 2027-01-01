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
    await row.click({ button: 'right' });
    await page.getByRole('button', { name: 'Delete chat', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeEditable();
    await expect.poll(() => app.agent.snapshot().state).toBeNull();
    await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeVisible();
    expect(fixture.requests.filter(request => request.method === 'thread/delete')).toEqual([{ method: 'thread/delete', params: { threadId: remove } }]);

    await page.getByRole('button', { name: 'Projects', exact: true }).click({ button: 'right' });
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

test('archive hides the logical chat without changing either native version', async ({ page }) => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'ui');
  const launch = () => createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  let app = await launch();
  try {
    const keep = seedHistory(fixture.codex, fixture.cwd, 1).path;
    const original = seedHistory(fixture.codex, fixture.cwd, 2).path;
    const latest = seedHistory(fixture.codex, fixture.cwd, 3).path;
    await app.agent.rename(keep, 'Keep this chat');
    await app.agent.rename(latest, 'Hide this chat');
    await app.metadata.update(metadata => ({
      ...metadata,
      sessionVersions: { [original]: [original, latest] },
      groups: [...metadata.groups, { id: 'projects', name: 'Projects', collapsed: false }],
      sessionGroups: { [original]: 'projects' },
    }));
    await app.agent.open({ path: original });
    const nativeBefore = await fixture.codex.request('thread/list', { limit: 100 });
    const archiveStart = fixture.requests.length;

    await page.goto(`${app.url}/#${app.token}`);
    const row = page.getByRole('button', { name: /^Hide this chat Finished/ });
    await expect(row).toBeVisible();
    await page.getByRole('button', { name: /^Hide this chat Finished/ }).click({ button: 'right' });
    await expect(page.getByRole('button', { name: 'Delete chat', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Archive chat', exact: true }).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => app.agent.snapshot().state).toBeNull();
    await expect(page.getByRole('button', { name: /^Keep this chat Finished/ })).toBeVisible();
    expect(app.metadata.get().archivedSessions).toEqual([original]);
    expect(app.metadata.get().sessionGroups[original]).toBe('projects');
    expect(app.metadata.get().lastSession).toBeUndefined();
    expect(fixture.requests.slice(archiveStart).filter(request => ['thread/archive', 'thread/delete', 'turn/interrupt', 'thread/start'].includes(request.method))).toEqual([]);
    expect(await fixture.codex.request('thread/list', { limit: 100 })).toEqual(nativeBefore);

    await app.close();
    app = await launch();
    await page.goto(`${app.url}/#${app.token}`);
    await expect(page.getByRole('button', { name: /^Keep this chat Finished/ })).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(page.locator(`[data-session-path="${original}"], [data-session-path="${latest}"]`)).toHaveCount(0);
    await expect(app.agent.open({ path: original })).rejects.toThrow(/archived in Canvas/);
    await expect(app.agent.open({ path: latest })).rejects.toThrow(/not available to Codex/);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('sidebar undo restores archived chats newest first without taking text undo', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    const first = seedHistory(fixture.codex, fixture.cwd, 1).path;
    const second = seedHistory(fixture.codex, fixture.cwd, 1).path;
    await app.agent.rename(first, 'First archive');
    await app.agent.rename(second, 'Second archive');
    await page.goto(`${app.url}/#${app.token}`);
    const firstRow = page.getByRole('button', { name: /^First archive Finished/ });
    const secondRow = page.getByRole('button', { name: /^Second archive Finished/ });
    for (const row of [firstRow, secondRow]) {
      await expect(row).toBeVisible();
      await row.click({ button: 'right' });
      await page.getByRole('button', { name: 'Archive chat', exact: true }).click();
      await expect(row).toHaveCount(0);
    }
    expect(app.metadata.get().archivedSessions).toEqual([first, second]);
    await expect(page.getByRole('navigation', { name: 'Sessions' })).toBeFocused();
    await page.keyboard.press('Control+z');
    await expect(secondRow).toBeVisible();
    await expect(firstRow).toHaveCount(0);
    await page.keyboard.press('Meta+z');
    await expect(firstRow).toBeVisible();
    expect(app.metadata.get().archivedSessions).toEqual([]);

    await firstRow.click({ button: 'right' });
    await page.getByRole('button', { name: 'Archive chat', exact: true }).click();
    await expect(firstRow).toHaveCount(0);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).focus();
    await page.keyboard.press('Control+z');
    expect(app.metadata.get().archivedSessions).toEqual([first]);
  } finally { await app.close(); await fixture.close(); }
});

test('deletes an edited chat and its hidden history from the sidebar', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    const original = seedHistory(fixture.codex, fixture.cwd, 2).path;
    const keep = seedHistory(fixture.codex, fixture.cwd, 1).path;
    const { thread: latest } = await fixture.codex.request<{ thread: { id: string } }>('thread/fork', { threadId: original });
    await app.agent.rename(keep, 'Unrelated chat');
    await app.agent.rename(latest.id, 'Edited chat');
    await app.metadata.update(metadata => ({
      ...metadata,
      sessionVersions: { [original]: [original, latest.id] },
    }));
    await app.agent.open({ path: original });

    await page.goto(`${app.url}/#${app.token}`);
    const row = page.getByRole('button', { name: /^Edited chat Finished/ });
    await expect(row).toBeVisible();
    await row.click({ button: 'right' });
    await page.getByRole('button', { name: 'Delete chat', exact: true }).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Unrelated chat Finished/ })).toBeVisible();
    await expect.poll(() => app.agent.snapshot().state).toBeNull();
    const remaining = await fixture.codex.request<{ data: { id: string }[] }>('thread/list', { limit: 100 });
    expect(remaining.data.map(thread => thread.id)).toEqual([keep]);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('switches away from the current chat before deletion finishes and restores it after rejection', async ({ page }) => {
  const fixture = await createFixture();
  const native = fixture.codex.request.bind(fixture.codex);
  let release!: () => void, reached!: () => void;
  const hold = new Promise<void>(done => { release = done; });
  const started = new Promise<void>(done => { reached = done; });
  fixture.codex.request = async <T>(method: string, params?: unknown) => {
    if (method !== 'thread/delete') return native<T>(method, params);
    reached();
    await hold;
    throw new Error('Codex rejected the deletion.');
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex, dev: true });
  try {
    const { path } = seedHistory(fixture.codex, fixture.cwd, 1);
    await app.agent.rename(path, 'Current chat');
    await app.agent.open({ path });
    await page.goto(`${app.url}/#${app.token}`);
    const header = page.locator('.session-header');
    const row = page.getByRole('button', { name: /^Current chat Finished/ });
    const transcript = page.getByRole('article', { name: 'Codex message' });
    await expect(header).toHaveText(/Current chat/);
    await expect(transcript.first()).toBeVisible();
    await row.click({ button: 'right' });
    await page.getByRole('button', { name: 'Delete chat', exact: true }).click();

    await expect(header).toHaveText(/New chat/);
    await expect(transcript).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await started;
    expect(app.agent.snapshot().state?.sessionFile).toBe(path);
    release();

    await expect(page.getByRole('alert')).toHaveText('Codex rejected the deletion.');
    await expect(header).toHaveText(/Current chat/);
    await expect(row).toBeVisible();
    await expect(transcript.first()).toBeVisible();
  } finally { release(); await page.close(); await app.close(); await fixture.close(); }
});
