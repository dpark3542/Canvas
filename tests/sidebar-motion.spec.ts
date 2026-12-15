import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`chat and folder sidebar transitions respect ${reducedMotion}`, async ({ page }) => {
    const fixture = await createFixture();
    const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
    try {
      seedHistory(fixture.codex, fixture.cwd, 1);
      await page.setViewportSize({ width: 1200, height: 800 });
      await page.emulateMedia({ reducedMotion });
      const motion: string[] = [];
      await page.exposeFunction('recordSidebarMotion', (id: string) => { motion.push(id); });
      await page.addInitScript(() => {
        const original = Element.prototype.animate;
        Element.prototype.animate = function (...args) {
          const animation = original.apply(this, args);
          queueMicrotask(() => {
            if (animation.id.startsWith('canvas-sidebar-')) {
              void (window as unknown as { recordSidebarMotion: (id: string) => Promise<void> }).recordSidebarMotion(animation.id);
            }
          });
          return animation;
        };
      });
      await page.goto(`${app.url}/#${app.token}`);
      const tree = page.getByRole('navigation', { name: 'Sessions' });
      await expect(tree.getByRole('button', { name: /Finished/ }).first()).toBeVisible();
      expect(motion).toEqual([]);

      await tree.focus();
      await tree.press('Shift+F10');
      await page.getByRole('button', { name: 'New folder', exact: true }).click();
      const folder = tree.getByRole('button', { name: 'New folder', exact: true });
      await expect(folder).toBeVisible();
      if (reducedMotion === 'no-preference') await expect.poll(() => motion.filter(id => id === 'canvas-sidebar-enter')).toHaveLength(1);

      await folder.click({ button: 'right' });
      await page.getByRole('button', { name: 'New chat', exact: true }).click();
      const chat = tree.getByRole('region', { name: 'Folder New folder' }).getByRole('button', { name: /^New chat Finished/ });
      await expect(chat).toBeVisible();
      if (reducedMotion === 'no-preference') await expect.poll(() => motion.filter(id => id === 'canvas-sidebar-enter')).toHaveLength(2);

      await chat.click({ button: 'right' });
      await page.getByRole('button', { name: 'Delete chat', exact: true }).click();
      await expect(chat).toHaveCount(0);
      if (reducedMotion === 'no-preference') await expect.poll(() => motion.filter(id => id === 'canvas-sidebar-exit')).toHaveLength(1);

      await folder.click({ button: 'right' });
      await page.getByRole('button', { name: 'Delete folder', exact: true }).click();
      await expect(folder).toHaveCount(0);
      if (reducedMotion === 'no-preference') await expect.poll(() => motion.filter(id => id === 'canvas-sidebar-exit')).toHaveLength(2);
      else expect(motion).toEqual([]);
      await expect(tree.locator('.sidebar-motion-ghost')).toHaveCount(0);
    } finally { await page.close(); await app.close(); await fixture.close(); }
  });
}
