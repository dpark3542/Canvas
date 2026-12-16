import { test, expect, type Locator } from '@playwright/test';
import { createTopLevelFolder } from './browser-helpers.ts';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

const selected = (field: Locator) => field.evaluate(node => {
  const input = node as HTMLInputElement | HTMLTextAreaElement;
  return input.value.slice(input.selectionStart!, input.selectionEnd!);
});
const caret = (field: Locator, position: number) => field.evaluate((node, at) => {
  const input = node as HTMLInputElement | HTMLTextAreaElement;
  input.focus();
  input.setSelectionRange(at, at);
}, position);

test('period selection shortcuts work in dialog fields, Notes, and selectable Details text', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await app.metadata.update(meta => ({ ...meta, contextEnabled: true, sessionContexts: {
      ...meta.sessionContexts, [id]: [{ id: 'context-test', kind: 'assumption', text: 'Assume Boost. Use C++20.' }],
    } }));
    await page.goto(`${app.url}/#${app.token}`);
    await createTopLevelFolder(page);
    await page.locator('.folder-toggle').getByText('New folder', { exact: true }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    const folder = page.getByRole('textbox', { name: 'Folder name', exact: true });
    await folder.fill('Alpha beta.');
    await caret(folder, 2);
    await page.keyboard.press('Control+Period');
    expect(await selected(folder)).toBe('Alpha');
    await page.keyboard.press('Control+Period');
    expect(await selected(folder)).toBe('Alpha beta.');
    await page.keyboard.press('Control+Shift+Period');
    expect(await selected(folder)).toBe('Alpha');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const note = page.getByRole('textbox', { name: 'Private notes' });
    await note.fill('Keep this line.\n\nAnother line.');
    await caret(note, 2);
    await page.keyboard.press('Meta+Period');
    expect(await selected(note)).toBe('Keep');
    await page.keyboard.press('Meta+Shift+Period');
    expect(await selected(note)).toBe('');
    expect(await note.evaluate(node => (node as HTMLTextAreaElement).selectionStart)).toBe(2);

    await page.locator('.right-pane summary').filter({ hasText: /^Context/ }).click();
    const row = page.getByText('Assume Boost. Use C++20.', { exact: true });
    await row.evaluate(element => {
      (document.activeElement as HTMLElement | null)?.blur();
      const node = element.firstChild!;
      document.getSelection()!.setBaseAndExtent(node, 8, node, 8);
    });
    const selection = () => page.evaluate(() => document.getSelection()?.toString());
    await page.keyboard.press('Control+Period');
    expect(await selection()).toBe('Boost');
    await page.keyboard.press('Control+Period');
    expect(await selection()).toBe('Assume Boost.');
    await page.keyboard.press('Control+Shift+Period');
    expect(await selection()).toBe('Boost');
  } finally {
    await app.close();
    await fixture.close();
  }
});

const fieldPoint = (field: Locator, length: number) => field.evaluate((node, end) => {
  const input = node as HTMLInputElement | HTMLTextAreaElement;
  const rect = input.getBoundingClientRect();
  const css = getComputedStyle(input);
  const ruler = document.createElement('canvas').getContext('2d')!;
  ruler.font = css.font;
  return {
    x: rect.x + parseFloat(css.paddingLeft) + parseFloat(css.borderLeftWidth) + ruler.measureText(input.value.slice(0, end)).width - input.scrollLeft + 1,
    y: rect.y + parseFloat(css.paddingTop) + parseFloat(css.borderTopWidth) + 8,
  };
}, length);

const textPoint = (text: Locator, index: number) => text.evaluate((node, at) => {
  const range = document.createRange();
  range.setStart(node.firstChild!, at);
  range.setEnd(node.firstChild!, at + 1);
  const rect = range.getBoundingClientRect();
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}, index);

test('plain clicks place a caret first, then expand and share the keyboard undo stack', async ({ page }) => {
  // Measure text coordinates only after panes have taken their final positions.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await app.metadata.update(meta => ({ ...meta, contextEnabled: true, sessionContexts: {
      ...meta.sessionContexts, [id]: [{ id: 'click-context', kind: 'assumption', text: 'Assume Boost. Use standard C++.' }],
    } }));
    await page.goto(`${app.url}/#${app.token}`);
    await createTopLevelFolder(page);
    await page.locator('.folder-toggle').getByText('New folder', { exact: true }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    const folder = page.getByRole('textbox', { name: 'Folder name', exact: true });
    await folder.fill('Alpha beta. Gamma delta.');
    const first = await fieldPoint(folder, 2);
    await page.mouse.click(first.x, first.y);
    expect(await selected(folder)).toBe('');
    expect(await folder.evaluate(node => (node as HTMLInputElement).selectionStart)).toBe(2);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    expect(await selected(folder)).toBe('Alpha');
    await page.mouse.down({ clickCount: 3 });
    await page.mouse.up({ clickCount: 3 });
    expect(await selected(folder)).toBe('Alpha beta.');
    await page.keyboard.press('Control+Period');
    expect(await selected(folder)).toBe('Alpha beta. Gamma delta.');
    const second = await fieldPoint(folder, 8);
    await page.mouse.click(second.x, second.y);
    expect(await selected(folder)).toBe('');
    await page.mouse.click(second.x, second.y);
    expect(await selected(folder)).toBe('beta');
    await page.keyboard.press('Control+Shift+Period');
    expect(await selected(folder)).toBe('');
    expect(await folder.evaluate(node => (node as HTMLInputElement).selectionStart)).toBe(8);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await prompt.fill('Compose a reply.');
    const composer = await fieldPoint(prompt, 3);
    await page.mouse.click(composer.x, composer.y);
    expect(await selected(prompt)).toBe('');
    await page.mouse.click(composer.x, composer.y);
    expect(await selected(prompt)).toBe('Compose');

    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const note = page.getByRole('textbox', { name: 'Private notes' });
    await note.fill('Keep this line. Another sentence.');
    // Model the native selection during a drag without relying on the exact
    // Chromium text/drag behavior of a synthetic press.
    await note.evaluate(element => {
      const input = element as HTMLTextAreaElement;
      input.focus();
      input.setSelectionRange(6, 6);
      const pointer = { bubbles: true, isPrimary: true, pointerType: 'mouse', pointerId: 1, clientY: 10 };
      input.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, clientX: 10 }));
      input.setSelectionRange(6, 12);
      input.dispatchEvent(new PointerEvent('pointermove', { ...pointer, clientX: 40 }));
      input.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: 40, clientY: 10 }));
    });
    expect(await selected(note)).toBe('his li');
    const privateText = await fieldPoint(note, 2);
    await page.mouse.click(privateText.x, privateText.y);
    expect(await selected(note)).toBe('');
    await page.mouse.click(privateText.x, privateText.y);
    expect(await selected(note)).toBe('Keep');

    await page.locator('.right-pane summary').filter({ hasText: /^Context/ }).click();
    const row = page.getByText('Assume Boost. Use standard C++.', { exact: true });
    const spot = await textPoint(row, 8);
    const selection = () => page.evaluate(() => document.getSelection()?.toString());
    await page.mouse.click(spot.x, spot.y);
    expect(await selection()).toBe('');
    expect(await page.evaluate(() => document.getSelection()?.isCollapsed)).toBe(true);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    expect(await selection()).toBe('Boost');
    await page.mouse.down({ clickCount: 3 });
    await page.mouse.up({ clickCount: 3 });
    expect(await selection()).toBe('Assume Boost.');
    await page.keyboard.press('Meta+Shift+Period');
    expect(await selection()).toBe('Boost');

  } finally {
    await app.close();
    await fixture.close();
  }
});

test('user and agent messages paint a caret before expanding without becoming editable', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Alpha beta. Gamma delta.');
    await prompt.press('Enter');
    const user = page.locator('article.user');
    const agent = page.locator('article.assistant').filter({ hasText: 'Fixture reply:' });
    await expect(agent).toBeVisible();
    for (const [message, paragraph, offset] of [[user, 'Alpha beta. Gamma delta.', 2], [agent, 'Fixture reply: Alpha beta. Gamma delta.', 17]] as const) {
      const rendered = message.getByText(paragraph, { exact: true });
      const point = await textPoint(rendered, offset);
      await page.mouse.click(point.x, point.y);
      const marker = message.locator('.message-caret');
      await expect(marker).toBeVisible();
      const bounds = (await marker.boundingBox())!;
      expect(Math.abs(bounds.x - point.x)).toBeLessThan(10);
      expect(point.y).toBeGreaterThan(bounds.y);
      expect(point.y).toBeLessThan(bounds.y + bounds.height);
      const selection = () => page.evaluate(() => document.getSelection()?.toString());
      expect(await selection()).toBe('');
      await page.keyboard.type('x');
      await expect(rendered).toHaveText(paragraph);
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
      await expect(marker).toHaveCount(0);
      expect(await selection()).toBe('Alpha');
      // A native triple-click can select the entire paragraph on mouse DOWN,
      // before Canvas applies its sentence selection on mouse UP.
      await page.mouse.down({ clickCount: 3 });
      expect(await selection()).toBe('Alpha');
      await page.mouse.up({ clickCount: 3 });
      expect(await selection()).toBe(paragraph.slice(0, paragraph.indexOf('.') + 1));
    }
    await prompt.click();
    await expect(page.locator('.message-caret')).toHaveCount(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('click and shortcut expand through a call and rendered equation before surrounding prose', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Use `f(x+y)` here.\n\n$$f(x+y)=z$$');
    await prompt.press('Enter');
    const reply = page.getByRole('article', { name: 'Codex message', exact: true }).last();
    const plain = reply.locator('code').filter({ hasText: 'f(x+y)' });
    const selection = () => page.evaluate(() => getSelection()?.toString().replace(/\u200b/g, ''));
    const placeAtX = async (locator: Locator) => {
      await locator.scrollIntoViewIfNeeded();
      return locator.evaluate(element => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          const i = node.textContent!.indexOf('x');
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(node, i); range.setEnd(node, i + 1);
          const r = range.getBoundingClientRect();
          return { x: r.left + r.width * .45, y: r.top + r.height / 2 };
        }
        throw new Error('Missing x');
      });
    };
    const p = await placeAtX(plain);
    await page.mouse.click(p.x, p.y);
    await expect.poll(selection).toBe('');
    for (const expected of ['x', 'x+y', '(x+y)', 'f(x+y)']) {
      await page.mouse.click(p.x, p.y);
      await expect.poll(selection).toBe(expected);
    }
    await page.keyboard.press('Control+Shift+Period');
    await expect.poll(selection).toBe('(x+y)');

    const equation = reply.locator('.katex-display .katex-html');
    const q = await placeAtX(equation);
    await page.mouse.click(q.x, q.y);
    await expect.poll(selection).toBe('');
    for (const expected of ['x', 'x+y', '(x+y)', 'f(x+y)', 'f(x+y)=z']) {
      await page.keyboard.press('Control+Period');
      await expect.poll(selection).toBe(expected);
    }
    await page.keyboard.press('Control+Shift+Period');
    await expect.poll(selection).toBe('f(x+y)');
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
