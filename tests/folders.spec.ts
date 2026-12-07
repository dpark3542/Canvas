import { test, expect } from '@playwright/test';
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
      await expect(dialog.getByLabel('Parent folder')).toHaveCount(0);
      await dialog.getByRole('textbox', { name: 'Folder name' }).fill(name);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(sidebar.locator(':scope > section').filter({ has: page.getByRole('button', { name, exact: true }) })).toHaveAttribute('aria-label', `Folder ${name}`);
    }
    await createFolder('Projects');
    await createFolder('Notes');
    const parent = sidebar.getByRole('region', { name: 'Folder Projects' });
    const child = sidebar.getByRole('region', { name: 'Folder Notes' });
    await child.getByRole('button', { name: 'Notes', exact: true }).dragTo(parent.getByRole('button', { name: 'Projects', exact: true }));
    await expect(parent.getByRole('region', { name: 'Folder Notes' })).toBeVisible();
    await page.reload();
    await expect(parent.getByRole('region', { name: 'Folder Notes' })).toBeVisible();
  } finally {
    await app.close();
    await fixture.close();
  }
});
