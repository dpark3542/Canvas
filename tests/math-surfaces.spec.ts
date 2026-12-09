import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('dollar math renders in both chat roles, private notes, and pending and sent annotations', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const send = page.getByRole('button', { name: 'Send prompt', exact: true });
    const math = 'Bound $x^2$.\n\n$$x+y=4$$\n\nLiteral dollar: $.';
    await prompt.fill(math + '\n\nEvidence excerpt.');
    await send.click();
    const user = page.getByRole('article', { name: 'You message', exact: true }).first();
    const assistant = page.getByRole('article', { name: 'Codex message', exact: true }).last();
    for (const message of [user, assistant]) {
      await expect(message.locator('.katex')).toHaveCount(2);
      await expect(message.locator('.katex-display')).toHaveCount(1);
      await expect(message.getByText('Literal dollar: $.', { exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const notes = page.getByRole('textbox', { name: 'Private notes', exact: true });
    await notes.fill(math);
    await notes.press('Enter');
    const saved = page.getByRole('list', { name: 'Saved notes' });
    await expect(saved.locator('.katex')).toHaveCount(2);
    await expect(saved.locator('.katex-display')).toHaveCount(1);
    await expect(saved.getByText('Literal dollar: $.', { exact: true })).toBeVisible();

    await assistant.getByText('Evidence excerpt.', { exact: true }).evaluate(el => {
      (document.activeElement as HTMLElement | null)?.blur();
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.press('Control+Alt+m');
    const comment = page.getByRole('textbox', { name: 'Comment', exact: true });
    await comment.fill('Explain $x^2$.\n\n$$x+y=4$$\n\nKeep $ literal and `$code$` unchanged.');
    await comment.press('Enter');
    const pending = page.getByLabel('Pending annotations');
    await expect(pending.locator('.katex')).toHaveCount(2);
    await expect(pending).toContainText('Keep $ literal and `$code$` unchanged.');
    await prompt.fill('Please address my annotation.');
    await send.click();
    const sent = page.getByRole('list', { name: 'Sent annotations', exact: true });
    await expect(sent.locator('.katex')).toHaveCount(2);
    await expect(sent.locator('.katex-display')).toHaveCount(1);
    await expect(sent).toContainText('Keep $ literal and `$code$` unchanged.');
    await page.reload();
    await expect(sent.locator('.katex')).toHaveCount(2);
  } finally { await app.close(); await fixture.close(); }
});
