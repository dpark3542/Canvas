import { expect, type Page } from '@playwright/test';

export async function newUnsortedChat(page: Page) {
  const unsorted = page.getByRole('button', { name: 'Unsorted', exact: true });
  await expect(unsorted).toBeEnabled();
  await unsorted.click({ button: 'right' });
  await page.getByRole('group', { name: 'Folder actions' }).getByRole('button', { name: 'New chat', exact: true }).click();
}

export async function createTopLevelFolder(page: Page) {
  await expect(page.getByRole('button', { name: 'Unsorted', exact: true })).toBeEnabled();
  const list = page.getByRole('navigation', { name: 'Sessions' });
  const height = (await list.boundingBox())!.height;
  await list.click({ button: 'right', position: { x: 16, y: height - 6 } });
  await page.getByRole('group', { name: 'Session list actions' }).getByRole('button', { name: 'New folder', exact: true }).click();
}
