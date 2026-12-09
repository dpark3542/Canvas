import { test, expect, type Locator } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('creates folders at the top level and lets users drag them into a parent', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const sidebar = page.getByRole('navigation', { name: 'Sessions' });
    const newFolder = page.locator('.sidebar-actions').getByRole('button', { name: 'New folder', exact: true });
    await newFolder.click();
    const parent = sidebar.getByRole('region', { name: 'Folder New folder', exact: true });
    await expect(sidebar.locator(':scope > section').and(parent)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await newFolder.click();
    const child = sidebar.getByRole('region', { name: 'Folder New folder 2', exact: true });
    await expect(sidebar.locator(':scope > section').and(child)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const projectButton = parent.getByRole('button', { name: 'New folder', exact: true });
    const grip = child.locator('.folder-grip');
    const root = page.locator('.folder-root-drop');
    await expect(projectButton).toHaveAttribute('aria-expanded', 'true');
    await expect(projectButton.locator('[data-folder-state]')).toHaveAttribute('data-folder-state', 'open');
    await grip.dragTo(projectButton);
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
    await startDrag(grip);
    await expect(root).toBeVisible();
    expect((await root.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    const target = (await root.boundingBox())!;
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 6 });
    await root.hover();
    await page.mouse.up();
    await expect(sidebar.locator(':scope > section').first()).toHaveAttribute('aria-label', 'Folder New folder 2');
    await expect(root).toHaveCount(0);

    await grip.dragTo(projectButton);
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

test('grips reorder chats within a folder and the order survives a reload', async ({ page }) => {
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
    const grip = (id: string) => row(id).locator('..').locator('.session-grip');
    await expect(rows).toHaveCount(3);
    const [a, b, c] = await order();
    await grip(c!).dragTo(row(a!), { targetPosition: { x: 9, y: 3 } });
    await expect.poll(order).toEqual([c, a, b]);
    await expect(row(ids[0])).toHaveAttribute('aria-current', 'page');
    await expect.poll(() => app.metadata.get().sessionOrder).toEqual([c, a, b]);

    await page.reload();
    await expect.poll(order).toEqual([c, a, b]);
    const target = row(c!);
    const height = (await target.boundingBox())!.height;
    await grip(ids[3]).dragTo(target, { targetPosition: { x: 9, y: height - 3 } });
    await expect.poll(order).toEqual([c, ids[3], a, b]);
    await expect(page.getByRole('region', { name: 'Folder Other', exact: true }).locator('[data-session-path]')).toHaveCount(0);
    await expect(row(ids[0])).toHaveAttribute('aria-current', 'page');
  } finally { await app.close(); await fixture.close(); }
});
