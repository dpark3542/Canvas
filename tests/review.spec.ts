import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { newUnsortedChat } from './browser-helpers.ts';

test('review thinking picker enables read-only annotations and Off retains existing ones', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex, dev: true });
  fixture.codex.backgroundTransform = data => ({ annotations: (data.visibleReplyTargets as { itemId: string }[]).map(item => ({
    itemId: item.itemId, quote: 'A wrong assertion', comment: 'A private correction.',
  })) });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    const picker = page.getByRole('combobox', { name:'Review thinking level' });
    await expect(picker).toHaveValue('');
    await expect(picker).toHaveCSS('border-top-width', '0px');
    const replyThinking = page.getByRole('combobox', { name:'Thinking level', exact: true });
    await replyThinking.selectOption('low');
    await expect(replyThinking).toHaveValue('low');
    await picker.selectOption('high');
    await expect(picker).toHaveValue('high');
    await expect(replyThinking).toHaveValue('low');
    await expect(picker).toHaveCSS('border-top-width', '0px');
    await expect(picker).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.getByRole('textbox', { name:'Prompt', exact:true }).fill('A wrong assertion');
    await page.getByRole('button', { name:'Send prompt', exact:true }).click();
    const annotation = page.getByRole('list', { name:'Reviewer annotations' });
    await expect(annotation).toContainText('A private correction.');
    const answer = page.getByRole('article', { name:'Codex message', exact:true }).filter({ hasText:'Fixture reply: A wrong assertion' });
    await expect(answer.getByRole('list', { name:'Reviewer annotations' })).toHaveCount(1);
    await expect(annotation.getByRole('button')).toHaveCount(1);
    await annotation.getByRole('button').click();
    await expect.poll(() => page.evaluate(() => [...(CSS.highlights.get('canvas-reviewer-annotation') ?? [])][0]?.toString())).toBe('A wrong assertion');
    await picker.selectOption('');
    await expect(picker).toHaveValue('');
    await expect(annotation).toContainText('A private correction.');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
