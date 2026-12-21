import { test, expect, type Locator } from '@playwright/test';
import { createTopLevelFolder } from './browser-helpers.ts';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('creates folders at the top level and lets users drag them into a parent', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const sidebar = page.getByRole('navigation', { name: 'Sessions' });
    await expect(page.getByRole('button', { name: 'New folder', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Unsorted', exact: true })).toBeEnabled();
    await sidebar.press('Shift+F10');
    const menu = page.getByRole('group', { name: 'Session list actions' });
    await expect(menu.getByRole('button', { name: 'New folder' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(sidebar).toBeFocused();
    await createTopLevelFolder(page);
    const parent = sidebar.getByRole('region', { name: 'Folder New folder', exact: true });
    await expect(sidebar.locator(':scope > section').and(parent)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await createTopLevelFolder(page);
    const child = sidebar.getByRole('region', { name: 'Folder New folder 2', exact: true });
    await expect(sidebar.locator(':scope > section').and(child)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const projectButton = parent.getByRole('button', { name: 'New folder', exact: true });
    const childRow = child.getByRole('button', { name: 'New folder 2', exact: true });
    const root = page.locator('.folder-root-drop');
    await expect(projectButton).toHaveAttribute('aria-expanded', 'true');
    await expect(projectButton.locator('[data-folder-state]')).toHaveAttribute('data-folder-state', 'open');
    await childRow.dragTo(projectButton, { sourcePosition: { x: 55, y: 15 } });
    await expect(parent.getByRole('region', { name: 'Folder New folder 2' })).toBeVisible();

    await projectButton.click();
    await expect(projectButton).toHaveAttribute('aria-expanded', 'false');
    await expect(projectButton.locator('[data-folder-state]')).toHaveAttribute('data-folder-state', 'closed');
    await expect(child).toHaveCount(0);
    await projectButton.click();
    await expect(child).toBeVisible();
    await page.reload();
    await expect(parent.getByRole('region', { name: 'Folder New folder 2' })).toBeVisible();

    async function startDrag(source: Locator) {
      await source.hover();
      const box = (await source.boundingBox())!;
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 9, box.y + box.height / 2);
    }
    await startDrag(childRow);
    await expect(root).toBeVisible();
    expect((await root.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    const target = (await root.boundingBox())!;
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 6 });
    await root.hover();
    await page.mouse.up();
    await expect(sidebar.locator(':scope > section').first()).toHaveAttribute('aria-label', 'Folder New folder 2');
    await expect(root).toHaveCount(0);

    await childRow.dragTo(projectButton, { sourcePosition: { x: 55, y: 15 } });
    await expect(parent.getByRole('region', { name: 'Folder New folder 2' })).toBeVisible();
    await child.getByRole('button', { name: 'New folder 2', exact: true }).click({ button: 'right' });
    const folderActions = page.getByRole('group', { name: 'Folder actions', exact: true });
    await expect(folderActions.getByRole('button', { name: 'Rename', exact: true })).toBeVisible();
    await expect(folderActions.getByRole('button', { name: 'Rename', exact: true }).locator('svg')).toBeVisible();
    await expect(folderActions.getByRole('button', { name: 'Delete folder', exact: true }).locator('svg')).toBeVisible();
    await expect(folderActions.getByRole('button', { name: /^Move to top/ })).toHaveCount(0);
    await folderActions.getByRole('button', { name: 'Rename', exact: true }).click();
    const rename = page.getByRole('dialog', { name: 'Rename folder' });
    const name = rename.getByRole('textbox', { name: 'Folder name' });
    await expect(name).toBeFocused();
    await expect(rename.getByRole('combobox')).toHaveCount(0);
    await name.fill('Renamed notes');
    await rename.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(rename).toHaveCount(0);
    await expect(parent.getByRole('region', { name: 'Folder Renamed notes' })).toBeVisible();
    await page.reload();
    await expect(parent.getByRole('region', { name: 'Folder Renamed notes' })).toBeVisible();
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('a root folder can drop above and below a nested folder', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.metadata.update(value => ({
      ...value,
      groups: [...value.groups,
        { id: 'project', name: 'Project', collapsed: false },
        { id: 'first', name: 'First', collapsed: false, parentId: 'project' },
        { id: 'second', name: 'Second', collapsed: false, parentId: 'project' },
        { id: 'movable', name: 'Movable', collapsed: false },
        { id: 'child', name: 'Child', collapsed: false, parentId: 'movable' }],
    }));
    await page.goto(`${app.url}/#${app.token}`);
    const nav = page.getByRole('navigation', { name: 'Sessions' });
    const projectFolders = nav.locator('[data-folder-id="project"] > .folder-sessions > section');
    const order = () => projectFolders.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.folderId));
    const row = (name: string) => nav.getByRole('button', { name, exact: true });
    const movable = row('Movable');
    await expect.poll(order).toEqual(['first', 'second']);

    // Drop in the spacing directly above a nested header, not on the header itself.
    const start = (await movable.boundingBox())!;
    await page.mouse.move(start.x + 60, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + 74, start.y + start.height / 2, { steps: 3 });
    await expect(page.locator('.folder-root-drop')).toBeVisible();
    const second = (await row('Second').boundingBox())!;
    await page.mouse.move(second.x + 65, second.y - 1, { steps: 8 });
    await page.mouse.move(second.x + 66, second.y - 1);
    await expect(nav.locator('[data-folder-id="second"]')).toHaveClass(/folder-drop-before/);
    await page.mouse.up();
    await expect.poll(order).toEqual(['first', 'movable', 'second']);
    await expect(nav.locator('[data-folder-id="movable"] [data-folder-id="child"]')).toBeVisible();

    // Pull it out as a root by using a root edge, then place it after a nested sibling.
    await movable.dragTo(row('Project'), { targetPosition: { x: 65, y: 3 } });
    await expect(nav.locator(':scope > [data-folder-id="movable"]')).toBeVisible();
    await movable.dragTo(row('Second'), { targetPosition: { x: 65, y: second.height - 3 } });
    await expect.poll(order).toEqual(['first', 'second', 'movable']);
    await page.reload();
    await expect.poll(order).toEqual(['first', 'second', 'movable']);
    await expect(nav.locator('[data-folder-id="movable"] [data-folder-id="child"]')).toBeVisible();
  } finally { await app.close(); await fixture.close(); }
});

test('whole chat rows reorder within a folder and the order survives a reload', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const ids = Array.from({ length: 4 }, () => fixture.codex.seedHistory(fixture.cwd, 1).id);
    await app.metadata.update(value => ({
      ...value,
      groups: [...value.groups, { id: 'project', name: 'Project', collapsed: false }, { id: 'other', name: 'Other', collapsed: false }],
      sessionGroups: Object.fromEntries(ids.map((id, index) => [id, index === 3 ? 'other' : 'project'])),
    }));
    await app.agent.open({ path: ids[0] });
    await page.goto(`${app.url}/#${app.token}`);
    const folder = page.getByRole('region', { name: 'Folder Project', exact: true });
    const rows = folder.locator('[data-session-path]');
    const order = () => rows.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.sessionPath));
    const row = (id: string) => page.locator(`[data-session-path="${id}"]`);
    await expect(rows).toHaveCount(3);
    const [a, b, c] = await order();
    await row(c!).dragTo(row(a!), { sourcePosition: { x: 58, y: 14 }, targetPosition: { x: 9, y: 3 } });
    await expect.poll(order).toEqual([c, a, b]);
    await expect(row(ids[0])).toHaveAttribute('aria-current', 'page');
    await expect.poll(() => app.metadata.get().sessionOrder).toEqual([c, a, b]);

    await page.reload();
    await expect.poll(order).toEqual([c, a, b]);
    const target = row(c!);
    const height = (await target.boundingBox())!.height;
    await row(ids[3]).dragTo(target, { sourcePosition: { x: 58, y: 14 }, targetPosition: { x: 9, y: height - 3 } });
    await expect.poll(order).toEqual([c, ids[3], a, b]);
    await expect(page.getByRole('region', { name: 'Folder Other', exact: true }).locator('[data-session-path]')).toHaveCount(0);
    await expect(row(ids[0])).toHaveAttribute('aria-current', 'page');
  } finally { await app.close(); await fixture.close(); }
});

test('opening or editing a chat leaves its sidebar position unchanged', async ({ page }) => {
  const fixture = await createFixture();
  fixture.codex.updateTimestampOnResume = true;
  const old = fixture.codex.seedHistory(fixture.cwd, 1).id;
  await new Promise(resolve => setTimeout(resolve, 12));
  const newer = fixture.codex.seedHistory(fixture.cwd, 1).id;
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ path: newer });
    await page.goto(`${app.url}/#${app.token}`);
    const folder = page.getByRole('region', { name: 'Folder Unsorted' });
    const rows = folder.locator('[data-session-path]');
    const order = () => rows.evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.sessionPath));
    const row = folder.locator(`[data-session-path="${old}"]`);
    await expect.poll(order).toEqual([newer, old]);
    const refresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/sessions');
    await row.hover();
    const box = (await row.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2 + 1);
    await page.mouse.up();
    await expect(row).toHaveAttribute('aria-current', 'page');
    await refresh;
    expect((await app.sessions.list())[0].path).toBe(old); // Native recency actually changed.
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'page');
    await expect.poll(order).toEqual([newer, old]);
    expect(app.metadata.get().sessionOrder).toBeUndefined();
    await page.reload();
    await expect.poll(order).toEqual([newer, old]);

    const prompt = page.getByRole('article', { name: 'You message' }).filter({ hasText: 'History prompt 0' });
    await prompt.hover();
    await prompt.getByRole('button', { name: 'Rewrite message' }).click();
    const rewrite = page.getByRole('dialog', { name: 'Edit your message' });
    await rewrite.getByRole('textbox', { name: 'Message', exact: true }).fill('Edited without moving');
    await rewrite.getByRole('button', { name: 'Save and send' }).click();
    await expect(page.getByText('Fixture reply: Edited without moving', { exact: true })).toBeVisible();
    await expect.poll(order).toEqual([newer, old]);
    await page.reload();
    await expect.poll(order).toEqual([newer, old]);
  } finally { await app.close(); await fixture.close(); }
});
