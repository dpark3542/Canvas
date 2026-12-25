import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('folder menu edits, cancels, and clears a multiline session start prompt', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.metadata.update(meta => ({ ...meta, groups: [...meta.groups, { id: 'math', name: 'Math', collapsed: false, cwd: fixture.cwd }] }));
    await page.goto(`${app.url}/#${app.token}`);
    const folder = page.getByRole('button', { name: 'Math', exact: true });
    const menu = page.getByRole('group', { name: 'Folder actions' });
    const openEditor = async () => {
      await folder.click({ button: 'right' });
      await menu.getByRole('button', { name: 'Prompt', exact: true }).click();
    };
    await openEditor();
    const dialog = page.getByRole('dialog', { name: 'Prompt: Math' });
    const field = dialog.getByRole('textbox', { name: 'Prompt' });
    await expect(field).toBeFocused();
    await field.fill('Use the Math defaults.\nShow the assumptions.');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    await openEditor();
    await expect(field).toHaveValue('Use the Math defaults.\nShow the assumptions.');
    await field.fill('Unsaved change');
    await field.press('Escape');
    await expect(dialog).toBeHidden();

    await folder.click({ button: 'right' });
    await menu.getByRole('button', { name: 'New chat', exact: true }).click();
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Actual question.');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(page.getByText('Fixture reply: Actual question.')).toBeVisible();
    await expect(page.locator('.conversation')).not.toContainText('Show the assumptions.');
    expect(fixture.codex.configuredInstructions.get(app.agent.view.state!.sessionId)).toContain('Show the assumptions.');
    expect(fixture.codex.folderPromptInjections).toEqual([]);

    await openEditor();
    await field.fill('');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(app.metadata.get().folderPrompts?.math).toBeUndefined();
  } finally {
    await app.close();
    await fixture.close();
  }
});
