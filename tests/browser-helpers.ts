import { expect, type Page } from '@playwright/test';

export async function newUnsortedChat(page: Page) {
  // The menu, like New folder, is disabled until Canvas connects.
  await expect(page.getByRole('button', { name: 'New folder', exact: true }).first()).toBeEnabled();
  await page.getByRole('button', { name: 'Unsorted', exact: true }).click({ button: 'right' });
  await page.getByRole('group', { name: 'Folder actions' }).getByRole('button', { name: 'New chat', exact: true }).click();
}
