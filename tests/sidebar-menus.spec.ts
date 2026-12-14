import { test, expect, type Locator } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('folder and chat options are opaque, above their neighbors, and still invoke their own actions', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const first = seedHistory(fixture.codex, fixture.cwd, 1).path;
    const second = seedHistory(fixture.codex, fixture.cwd, 1).path;
    await app.agent.rename(first, 'Primary chat');
    await app.agent.rename(second, 'Next chat');
    await app.agent.open({ path: first });
    await app.metadata.update(value => ({
      ...value,
      groups: [...value.groups, { id: 'projects', name: 'Projects', collapsed: false }],
      sessionGroups: { [first]: 'projects', [second]: 'projects' },
      sessionOrder: [first, second],
    }));
    await page.goto(`${app.url}/#${app.token}`);
    const folder = page.getByRole('button', { name: 'Projects', exact: true });
    const chat = page.locator(`[data-session-path="${first}"]`);
    const adjacentChat = page.locator(`[data-session-path="${second}"]`);

    async function openOver(trigger: Locator, background: Locator, dialogName: string) {
      await trigger.click({ button: 'right', position: { x: 70, y: 16 } });
      const panel = page.locator('.sidebar-row-context');
      await expect(panel).toBeVisible();
      const hit = await background.evaluate(element => {
        const behind = element.getBoundingClientRect();
        const menu = document.querySelector<HTMLElement>('.sidebar-row-context')!;
        const rect = menu.getBoundingClientRect();
        const x = Math.max(behind.left, rect.left) + 12;
        const y = Math.max(behind.top, rect.top) + 2;
        const style = getComputedStyle(menu);
        return {
          overlaps: x > Math.max(behind.left, rect.left) && y < Math.min(behind.bottom, rect.bottom),
          receivesClicks: menu.contains(document.elementFromPoint(x, y)),
          opaque: style.opacity === '1' && style.backgroundColor.startsWith('rgb('),
        };
      });
      expect(hit).toEqual({ overlaps: true, receivesClicks: true, opaque: true });
      const rename = panel.getByRole('button', { name: 'Rename', exact: true });
      const deleteColor = await panel.getByRole('button', { name: dialogName.replace('Rename', 'Delete'), exact: true })
        .evaluate(button => getComputedStyle(button).color);
      expect(deleteColor).not.toEqual(await rename.evaluate(button => getComputedStyle(button).color));
      await rename.click();
      await expect(panel).toHaveCount(0);
      await expect(page.getByRole('dialog', { name: dialogName })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      return deleteColor;
    }
    await expect(page.getByLabel(/^Options for/)).toHaveCount(0);
    const folderDelete = await openOver(folder, chat, 'Rename folder');
    expect(await openOver(chat, adjacentChat, 'Rename chat')).toBe(folderDelete);

    // A narrow drawer must not clip menu actions or trap keyboard focus.
    await page.setViewportSize({ width: 390, height: 480 });
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await adjacentChat.press('Shift+F10');
    const panel = page.locator('.sidebar-row-context');
    await expect(panel.getByRole('button', { name: 'Delete chat' })).toBeInViewport({ ratio: 1 });
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.y).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual(382);
    expect(box.y + box.height).toBeLessThanOrEqual(472);
    await panel.getByRole('button', { name: 'Rename' }).focus();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(adjacentChat).toBeFocused();
    await adjacentChat.press('ContextMenu');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Control+b');
    await expect(panel).toHaveCount(0);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
