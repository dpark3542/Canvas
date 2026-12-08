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
    async function createFolder(name: string) {
      await page.getByRole('button', { name: 'New folder', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'New folder' });
      await expect(dialog.getByRole('combobox')).toHaveCount(0);
      await dialog.getByRole('textbox', { name: 'Folder name' }).fill(name);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(sidebar.locator(':scope > section').filter({ has: page.getByRole('button', { name, exact: true }) })).toHaveAttribute('aria-label', `Folder ${name}`);
    }
    await createFolder('Projects');
    await createFolder('Notes');
    const parent = sidebar.getByRole('region', { name: 'Folder Projects' });
    const child = sidebar.getByRole('region', { name: 'Folder Notes' });
    const projectButton = parent.getByRole('button', { name: 'Projects', exact: true });
    const grip = child.locator('.folder-grip');
    const root = page.locator('.folder-root-drop');
    await expect(projectButton).toHaveAttribute('aria-expanded', 'true');
    await expect(projectButton.locator('[data-folder-state]')).toHaveAttribute('data-folder-state', 'open');
    await grip.dragTo(projectButton);
    await expect(parent.getByRole('region', { name: 'Folder Notes' })).toBeVisible();

    await projectButton.click();
    await expect(projectButton).toHaveAttribute('aria-expanded', 'false');
    await expect(projectButton.locator('[data-folder-state]')).toHaveAttribute('data-folder-state', 'closed');
    await expect(child).toHaveCount(0);
    await projectButton.click();
    await expect(child).toBeVisible();
    await page.reload();
    await expect(parent.getByRole('region', { name: 'Folder Notes' })).toBeVisible();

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
    await expect(sidebar.locator(':scope > section').first()).toHaveAttribute('aria-label', 'Folder Notes');
    await expect(root).toHaveCount(0);

    await grip.dragTo(projectButton);
    await expect(parent.getByRole('region', { name: 'Folder Notes' })).toBeVisible();
    await child.getByLabel('Options for folder Notes').click();
    await expect(child.getByRole('button', { name: 'Rename', exact: true })).toBeVisible();
    await expect(child.getByRole('button', { name: /^Move to top/ })).toHaveCount(0);
    await child.getByRole('button', { name: 'Rename', exact: true }).click();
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
