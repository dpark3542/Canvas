import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('opens text-entry dialogs with the input focused, without clicking it', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    const chat = seedHistory(fixture.codex, fixture.cwd, 1).path;
    await app.agent.rename(chat, 'Example chat');
    await app.agent.open({ path: chat });
    await app.metadata.update(metadata => ({ ...metadata, groups: [...metadata.groups, { id: 'example', name: 'Example folder', collapsed: false }] }));
    await page.goto(`${app.url}/#${app.token}`);

    async function typeInDialog(title: string, name: string) {
      const dialog = page.getByRole('dialog', { name: title });
      const field = dialog.getByRole('textbox', { name, exact: true });
      await expect(field).toBeFocused();
      await page.keyboard.press('End');
      await page.keyboard.type(' Z');
      await expect(field).toHaveValue(/ Z$/);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }

    await page.getByRole('button', { name: 'Example folder', exact: true }).click({ button: 'right' });
    await page.getByRole('button', { name: /^Edit Working directory:/ }).click();
    const path = page.getByRole('combobox', { name: 'Working directory', exact: true });
    await expect(path).toBeFocused();
    await path.press('Escape');
    await expect(path).toHaveCount(0);
    await page.keyboard.press('Escape');

    const title = page.getByRole('button', { name: 'Rename session: Example chat', exact: true });
    await title.click();
    const name = page.getByRole('textbox', { name: 'Session name', exact: true });
    await expect(name).toBeFocused();
    await name.fill('Discard this title');
    await name.press('Escape');
    await expect(title).toBeFocused();
    await expect(name).toHaveCount(0);

    await page.getByRole('button', { name: 'Example folder', exact: true }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await typeInDialog('Rename folder', 'Folder name');

    await page.getByRole('button', { name: 'Rewrite message', exact: true }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit your message' });
    await expect(editDialog.getByText('This replaces your message', { exact: false })).toHaveCount(0);
    await expect(editDialog.getByRole('button', { name: 'Save and send', exact: true })).toBeEnabled();
    await expect(editDialog.getByText('Replacement text', { exact: true })).toHaveCount(0);
    await typeInDialog('Edit your message', 'Message');

    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('/goal');
    await prompt.press('Enter');
    await typeInDialog('Set goal', 'Objective');
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
