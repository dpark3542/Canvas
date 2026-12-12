import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { UNSORTED } from '../folders.ts';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('empty Unsorted is a root folder even if missing from the client preferences', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.otherCwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.route('**/api/bootstrap', async route => {
      const response = await route.fetch();
      const bootstrap = await response.json();
      bootstrap.metadata.groups = [];
      await route.fulfill({ response, json: bootstrap });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const folder = page.getByRole('navigation', { name: 'Sessions' }).locator(':scope > [data-folder-id="canvas.unsorted"]');
    const unsorted = folder.getByRole('button', { name: 'Unsorted', exact: true });
    await expect(unsorted).toBeEnabled();
    await expect(folder.locator('[data-session-path]')).toHaveCount(0);
    await unsorted.click({ button: 'right' });
    const actions = page.getByRole('group', { name: 'Folder actions' });
    await expect(actions.getByRole('button', { name: /Rename|Delete folder|Working directory/ })).toHaveCount(0);
    await actions.getByRole('button', { name: 'New chat', exact: true }).click();
    await expect(folder.locator('[data-session-path]')).toHaveCount(1);
    expect(app.agent.view.cwd).toBe(fixture.cwd);
    expect(app.metadata.get().sessionGroups[app.agent.view.state!.sessionId]).toBe(UNSORTED);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
