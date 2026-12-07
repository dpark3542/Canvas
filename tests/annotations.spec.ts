import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { splitAnnotatedPrompt } from '../server/input.ts';

test('sent annotations sit above unchanged message text and survive reopening', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const send = page.getByRole('button', { name: 'Send prompt', exact: true });
    const seed = 'First excerpt and second excerpt.';
    await prompt.fill(seed);
    await send.click();
    const original = page.getByText(`Fixture reply: ${seed}`, { exact: true });
    await expect(original).toBeVisible();

    for (const [quote, comment] of [['First excerpt', 'Clarify the first part.'], ['second excerpt', 'Give the second part an example.']]) {
      const narrow = quote === 'second excerpt';
      if (narrow) await page.setViewportSize({ width: 390, height: 844 });
      await original.evaluate((node, text) => {
        const value = node.firstChild!;
        const start = value.textContent!.indexOf(text);
        if (start < 0) throw new Error('Annotation selection not found');
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        const range = document.createRange();
        range.setStart(value, start); range.setEnd(value, start + text.length);
        const selection = window.getSelection()!;
        selection.removeAllRanges(); selection.addRange(range);
      }, quote);
      if (narrow) await page.getByRole('button', { name: 'Annotate selected text' }).click();
      else await page.keyboard.press('Control+Alt+m');
      const dialog = page.getByRole('dialog', { name: 'Add annotation', exact: true });
      const field = dialog.getByRole('textbox', { name: 'Comment', exact: true });
      await expect(field).toBeFocused();
      const bounds = await dialog.boundingBox();
      expect(bounds?.height).toBeLessThan(155);
      expect(bounds?.width).toBeLessThanOrEqual(320);
      const sourceBounds = await original.boundingBox();
      expect(bounds && sourceBounds && bounds.y >= sourceBounds.y + sourceBounds.height - 1).toBe(true);
      if (narrow && bounds) expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);

      await page.keyboard.type(comment);
      if (quote === 'First excerpt') {
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('Keep it brief.');
        await expect(field).toHaveValue(comment + '\nKeep it brief.');
      }
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect(prompt).toBeFocused();
    }
    await page.setViewportSize({ width: 1360, height: 900 });
    const body = 'Please address both.';
    await prompt.fill(body);
    await send.click();
    const sent = page.getByRole('article', { name: 'You message', exact: true }).filter({ hasText: body });
    async function expectCards() {
      const notes = sent.getByRole('list', { name: 'Sent annotations', exact: true });
      const cards = notes.getByRole('listitem');
      await expect(cards).toHaveCount(2);
      await expect(cards.nth(0)).toContainText('Clarify the first part.');
      await expect(cards.nth(1)).toContainText('Give the second part an example.');
      await expect(sent.locator('.annotated-message-body')).toHaveText(body);
      await expect(sent).not.toContainText('Conversation annotations');
      const [a, b] = await Promise.all([notes.boundingBox(), sent.locator('.annotated-message-body').boundingBox()]);
      expect(a && b && a.y + a.height <= b.y).toBe(true);
    }
    await expectCards();
    const envelope = fixture.requests.filter(request => request.method === 'turn/start').at(-1)?.params as { input: { text: string }[] };
    expect(splitAnnotatedPrompt(envelope.input[0].text)).toMatchObject({ message: body, annotations: [{ quote: 'First excerpt' }, { quote: 'second excerpt' }] });

    await expect(send).toBeVisible();
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.getByRole('button', { name: 'Create chat', exact: true }).click();
    await expect(sent).toHaveCount(0);
    await page.getByRole('button', { name: /^First excerpt and second excerpt\./ }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expectCards();
  } finally {
    await app.close();
    await fixture.close();
  }
});
