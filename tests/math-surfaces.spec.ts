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

test('display equations preserve list nesting and do not consume the math that follows', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill(String.raw`The recurrence:

3. Compute $d_i$.

   $$
   \mathrm{dp2}[i][z]=\max\left(a,
   \max_{x+y+d_i=z}(b+c)\right).
   $$

   Keep $s$ vertices.

   - Check the bound:

     \[
     x+y=z
     \]

     Then take $z=4$.

4. Finish with $m$.

Outside the list, $n$ still renders.`);
    await prompt.press('Enter');
    for (const name of ['You message', 'Codex message']) {
      const message = page.getByRole('article', { name, exact: true }).last();
      const list = message.locator('ol');
      const first = list.locator(':scope > li').first();
      await expect(list.locator(':scope > li')).toHaveCount(2);
      await expect(first.locator('.katex-display')).toHaveCount(2);
      await expect(first.locator('ul > li .katex-display')).toHaveCount(1);
      await expect(first.locator('p').filter({ hasText: 'Keep' }).locator('.katex')).toHaveCount(1);
      await expect(message.locator('.katex')).toHaveCount(7);
    }
  } finally { await app.close(); await fixture.close(); }
});

test('display math supports both whole-equation comments and exact mouse selections after reload', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill(String.raw`Take $x^2$.

$$c + \frac{a_i}{b_j} = c$$`);
    await prompt.press('Enter');
    const assistant = page.getByRole('article', { name: 'Codex message', exact: true }).last();
    for (const [index, quote, comment] of [
      [0, String.raw`\(x^2\)`, 'Is the exponent fixed?'],
      [1, String.raw`\[c + \frac{a_i}{b_j} = c\]`, 'Why is the denominator nonzero?'],
    ] as const) {
      const math = assistant.locator('.katex').nth(index);
      await expect(math).toBeVisible();
      await math.evaluate((element, index) => {
        (document.activeElement as HTMLElement | null)?.blur();
        const visual = element.querySelector('.katex-html')!;
        const glyph = document.createTreeWalker(visual, NodeFilter.SHOW_TEXT).nextNode()!;
        const selection = getSelection()!;
        if (index === 0) selection.setBaseAndExtent(glyph, 0, glyph, glyph.textContent!.length);
        else {
          const range = document.createRange();
          range.selectNode(element);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }, index);
      await page.getByRole('button', { name: 'Annotate selected text' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add annotation' });
      await expect(dialog.locator('blockquote')).toHaveAttribute('title', quote);
      await expect(dialog.locator('blockquote .katex')).toBeVisible();
      const field = dialog.getByRole('textbox', { name: 'Comment' });
      await expect(field).toBeFocused();
      await field.fill(comment);
      await field.press('Enter');
    }

    const display = assistant.locator('.katex-display .katex-html');
    const lastC = display.getByText('c', { exact: true }).last();
    await expect(lastC).toBeVisible();
    await lastC.scrollIntoViewIfNeeded();
    const glyph = await lastC.evaluate(element => {
      (document.activeElement as HTMLElement | null)?.blur();
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, right: rect.right, y: (rect.top + rect.bottom) / 2 };
    });
    await page.mouse.move(glyph.left + .5, glyph.y);
    await page.mouse.down();
    await page.mouse.move(glyph.right - .5, glyph.y, { steps: 8 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'Annotate selected text' }).click();
    const partial = page.getByRole('dialog', { name: 'Add annotation' });
    await expect(partial.locator('blockquote')).toHaveText('c');
    const partialField = partial.getByRole('textbox', { name: 'Comment' });
    await partialField.fill('Why is the right-hand c here?');
    await partialField.press('Enter');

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
        { quote: String.raw`\[c + \frac{a_i}{b_j} = c\]`, comment: 'Why is the denominator nonzero?' },
        { quote: 'c', comment: 'Why is the right-hand c here?', anchor: { projection: 'display-glyphs' } },
      ],
    });
    await page.reload();
    const jump = sent.getByRole('button').filter({ hasText: 'Why is the right-hand c here?' });
    await jump.click();
    await expect.poll(async () => {
      const expected = page.getByRole('article', { name: 'Codex message', exact: true }).first().locator('.katex-display .katex-html').getByText('c', { exact: true }).last();
      return expected.evaluate(element => {
        const range = [...(CSS.highlights.get('canvas-sent-annotation') ?? [])][0] as Range | undefined;
        return range ? [range.toString(), element.contains(range.startContainer)] : null;
      });
    }).toEqual(['c', true]);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
