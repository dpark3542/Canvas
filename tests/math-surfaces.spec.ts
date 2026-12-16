import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { splitAnnotatedPrompt } from '../server/input.ts';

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
      const equation = message.locator('.katex-display');
      await expect(equation).toBeVisible();
      await expect(equation).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(equation).toHaveCSS('border-top-width', '0px');
      await expect(equation).not.toHaveAttribute('data-focus-box');
      await expect(message.getByRole('button', { name: 'Expand equation' })).toHaveCount(0);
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

test('a selection on inline or unboxed display math annotates the original TeX and jumps back after reload', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill(String.raw`Take $x^2$.

$$\frac{a_i}{b_j} = c$$`);
    await prompt.press('Enter');
    const assistant = page.getByRole('article', { name: 'Codex message', exact: true }).last();
    for (const [index, quote, comment] of [
      [0, String.raw`\(x^2\)`, 'Is the exponent fixed?'],
      [1, String.raw`\[\frac{a_i}{b_j} = c\]`, 'Why is the denominator nonzero?'],
    ] as const) {
      const math = assistant.locator('.katex').nth(index);
      await expect(math).toBeVisible();
      // Select one visible glyph, not the hidden MathML or the whole DOM wrapper.
      await math.evaluate(element => {
        (document.activeElement as HTMLElement | null)?.blur();
        const visual = element.querySelector('.katex-html')!;
        const glyph = document.createTreeWalker(visual, NodeFilter.SHOW_TEXT).nextNode()!;
        const selection = getSelection()!;
        selection.setBaseAndExtent(glyph, 0, glyph, glyph.textContent!.length);
      });
      await page.getByRole('button', { name: 'Annotate selected text' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add annotation' });
      await expect(dialog.locator('blockquote')).toHaveAttribute('title', quote);
      await expect(dialog.locator('blockquote .katex')).toBeVisible();
      const field = dialog.getByRole('textbox', { name: 'Comment' });
      await expect(field).toBeFocused();
      await field.fill(comment);
      await field.press('Enter');
    }

    const body = 'Please address the math comments.';
    await prompt.fill(body);
    await prompt.press('Enter');
    const sent = page.getByRole('list', { name: 'Sent annotations' });
    await expect(sent.locator('.katex')).toHaveCount(2);
    const envelope = fixture.requests.filter(request => request.method === 'turn/start').at(-1)?.params as { input: { text: string }[] };
    expect(splitAnnotatedPrompt(envelope.input[0].text)).toMatchObject({
      message: body,
      annotations: [
        { quote: String.raw`\(x^2\)`, comment: 'Is the exponent fixed?' },
        { quote: String.raw`\[\frac{a_i}{b_j} = c\]`, comment: 'Why is the denominator nonzero?' },
      ],
    });
    await page.reload();
    const jump = sent.getByRole('button').filter({ hasText: 'Why is the denominator nonzero?' });
    await jump.click();
    await expect.poll(() => page.evaluate(() => {
      const range = [...(CSS.highlights.get('canvas-sent-annotation') ?? [])][0] as Range | undefined;
      const element = range?.startContainer instanceof Element ? range.startContainer : range?.startContainer.parentElement;
      return element?.closest('.katex')?.querySelector('annotation')?.textContent;
    })).toBe(String.raw`\frac{a_i}{b_j} = c`);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
