import { test, expect, type Locator } from '@playwright/test';
import { createTopLevelFolder } from './browser-helpers.ts';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { numericIdentifierExample } from './selection-examples.ts';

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
    await app.agent.open({ cwd: fixture.cwd });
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

    await note.fill('Assume Boost. Use C++20.');
    await note.press('Enter');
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
    await app.agent.open({ cwd: fixture.cwd });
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

    await note.fill('Assume Boost. Use standard C++.');
    await note.press('Enter');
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
      expect(await selection()).toBe('Alpha beta.');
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
    for (const [index, expected] of ['x', 'x+y', '(x+y)', 'f(x+y)'].entries()) {
      await page.mouse.down({ clickCount: index + 2 });
      await page.mouse.up({ clickCount: index + 2 });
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

test('fenced code expands word, line, block, then message, and copies only its source', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText(text: string) { document.body.dataset.copiedBlock = text; return Promise.resolve(); },
      } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const code = 'const base = 10;\n  const total = base + 1;\nconsole.log(total);';
    const message = ['Before the code.', '', '```typescript', code, '```', '', 'After the code.'].join('\n');
    await prompt.fill(message);
    await prompt.press('Enter');
    const reply = page.getByRole('article', { name: 'Codex message', exact: true }).last();
    const block = reply.locator('[data-streamdown="code-block"]');
    const source = block.locator('[data-streamdown="code-block-body"] code');
    await expect(source).toContainText('total');
    await expect(source.locator('span[style]').first()).toBeVisible();
    await expect(reply.getByRole('button', { name: 'Copy message' })).toBeVisible();
    await expect.poll(() => app.agent.view.transcript.busy).toBe(false);
    await expect(block.getByRole('button', { name: 'Copy code' })).toBeEnabled();
    await source.evaluate(async element => { await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
    await source.evaluate(element => {
      (document.activeElement as HTMLElement | null)?.blur();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const at = node.textContent!.indexOf('total');
        if (at >= 0) {
          getSelection()!.setBaseAndExtent(node, at + 1, node, at + 1);
          return;
        }
      }
      throw new Error('Missing selection target');
    });
    const selection = () => page.evaluate(() => getSelection()?.toString());
    const expand = async () => { await page.keyboard.press('Control+Period'); };
    await expand();
    await expect.poll(selection).toBe('total');
    await expand();
    await expect.poll(async () => (await selection())?.replace(/^ +/, '')).toBe('const total = base + 1;');
    await expand();
    await expect.poll(async () => (await selection())?.trimEnd()).toBe(code);
    await expand();
    await expect.poll(selection).toMatch(/^Fixture reply: Before the code\.[\s\S]*After the code\.$/);
    await page.keyboard.press('Control+Shift+Period');
    await expect.poll(async () => (await selection())?.trimEnd()).toBe(code);

    const copy = block.getByRole('button', { name: /copy/i });
    await expect(copy).toBeVisible();
    const comment = page.getByRole('button', { name: 'Annotate selected text' });
    await expect(comment).toBeVisible();
    await expect.poll(async () => {
      const a = await comment.boundingBox(), b = await copy.boundingBox();
      return !!a && !!b && (a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
    }).toBe(true);
    await copy.click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-block', code + '\n');
    await expect(reply.getByRole('button', { name: 'Copy message' })).toBeVisible();
  } finally {
    await page.close(); await app.close(); await fixture.close();
  }
});

test('a wrapped sentence selects the visible line before the whole paragraph', async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 800 });
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const message = 'Alpha follows beta and gamma while delta follows epsilon and zeta until the sequence eventually stops.';
    await prompt.fill(message);
    await prompt.press('Enter');
    const paragraph = page.locator('article.user').getByText(message, { exact: true });
    const line = await paragraph.evaluate(element => {
      (document.activeElement as HTMLElement | null)?.blur();
      const node = element.firstChild!;
      const text = node.textContent!;
      const cursor = text.indexOf('Alpha') + 1;
      getSelection()!.setBaseAndExtent(node, cursor, node, cursor);
      const range = document.createRange();
      const y = (index: number) => {
        range.setStart(node, index); range.setEnd(node, index + 1);
        return range.getBoundingClientRect().top;
      };
      const top = y(cursor);
      const end = Array.from({ length: text.length }, (_, i) => i).find(i => y(i) > top + 1)!;
      return text.slice(0, end).trim();
    });
    expect(line).toContain('Alpha');
    expect(line).not.toContain('eventually');
    const selection = () => page.evaluate(() => getSelection()?.toString());
    await page.keyboard.press('Control+Period');
    await expect.poll(selection).toBe('Alpha');
    if (line.includes('Alpha follows beta')) {
      await page.keyboard.press('Control+Period');
      await expect.poll(selection).toBe('Alpha follows ');
    }
    await page.keyboard.press('Control+Period');
    await expect.poll(selection).toBe(line);
    await page.keyboard.press('Control+Period');
    await expect.poll(selection).toBe(message);
  } finally {
    await page.close(); await app.close(); await fixture.close();
  }
});

test('table and diagram copy controls use the block contents without copying the reply', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText(text: string) { document.body.dataset.copiedBlock = text; return Promise.resolve(); },
      } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const chart = 'graph LR\n    A --> B';
    const table = '| Name | Count |\n| --- | --- |\n| Alpha | 2 |';
    await prompt.fill(['Block examples.', '', table, '', '```mermaid', chart, '```', '', 'Do not copy this prose.'].join('\n'));
    await prompt.press('Enter');
    const reply = page.getByRole('article', { name: 'Codex message', exact: true }).last();
    await reply.getByRole('button', { name: 'Copy table', exact: true }).click();
    const asMarkdown = await page.locator('body').getAttribute('data-copied-block');
    expect(asMarkdown).toMatch(/\| Name \| Count \|\n\| [\- ]+\| [\- ]+\|\n\| Alpha \| 2 \|/);
    const diagram = reply.locator('[data-streamdown="mermaid-block"]');
    await diagram.getByRole('button', { name: /copy/i }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-block', chart + '\n');
  } finally {
    await page.close(); await app.close(); await fixture.close();
  }
});

test('selection expands through a trailing space then the adjacent word in the real composer', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root,'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox',{name:'Prompt',exact:true});
    const text = 'this is a test ';
    await prompt.fill(text);
    await caret(prompt,text.length);
    for (const expected of [' ', 'test ', text]) {
      await page.keyboard.press('Control+Period');
      expect(await selected(prompt)).toBe(expected);
    }
    for (const expected of ['test ', ' ', '']) {
      await page.keyboard.press('Control+Shift+Period');
      expect(await selected(prompt)).toBe(expected);
    }
    expect(await prompt.evaluate(el => (el as HTMLTextAreaElement).selectionStart)).toBe(text.length);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('successive clicks and shortcuts expand lexical compounds without skipping punctuation', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root,'ui'), dev: true, codex: fixture.codex });
  try {
    await page.setViewportSize({width:1400,height:900});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox',{name:'Prompt',exact:true});
    const text = 'The userscript is ready at codeforces-to-trace.user.js.';
    await prompt.fill(text);
    await prompt.press('Enter');
    const paragraph = page.locator('article.user').getByText(text,{exact:true});
    await expect(paragraph).toBeVisible();
    const point = await textPoint(paragraph,text.indexOf('user.js') + 1);
    const selection = () => page.evaluate(() => getSelection()?.toString());
    await page.mouse.click(point.x,point.y);
    await expect.poll(selection).toBe('');
    for (const [index,expected] of ['user','.user.','trace.user.js','codeforces-to-trace.user.js.',text].entries()) {
      await page.mouse.down({clickCount:index+2});
      await page.mouse.up({clickCount:index+2});
      await expect.poll(selection).toBe(expected);
    }
    await page.keyboard.press('Control+Shift+Period');
    await expect.poll(selection).toBe('codeforces-to-trace.user.js.');

    // The punctuation engine uses rendered text offsets across inline nodes,
    // not DOM-local strings or a special filename pattern.
    await prompt.fill('The name is namespace::group-member.**property**.value.');
    await prompt.press('Enter');
    const strong = page.locator('article.user').last().getByText('property',{exact:true});
    await expect(strong).toBeVisible();
    await strong.evaluate(element => {
      (document.activeElement as HTMLElement | null)?.blur();
      const node = element.firstChild!;
      getSelection()!.setBaseAndExtent(node,2,node,2);
    });
    for (const expected of ['property','.property.','member.property.value','group-member.property.value','namespace::group-member.property.value.','The name is namespace::group-member.property.value.']) {
      await page.keyboard.press('Control+Period');
      await expect.poll(selection).toBe(expected);
    }
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('word-start affinity and neighbors work with the actual composer and rendered message', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root,'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    for (const [text, offset, chain] of [
      ['this is a test', 5, ['is', 'this is a ', 'this is a test']],
      ['this considerably longer word', 5, ['considerably', 'this considerably longer ', 'this considerably longer word']],
    ] as const) {
      await prompt.fill(text);
      await caret(prompt, offset);
      for (const expected of chain) {
        await page.keyboard.press('Control+Period');
        expect(await selected(prompt)).toBe(expected);
      }
      for (const expected of [...chain.slice(0, -1).reverse(), '']) {
        await page.keyboard.press('Control+Shift+Period');
        expect(await selected(prompt)).toBe(expected);
      }
      expect(await prompt.evaluate(el => (el as HTMLTextAreaElement).selectionStart)).toBe(offset);
    }
    await prompt.fill('this **is** a test');
    await prompt.press('Enter');
    const paragraph = page.locator('article.user p').filter({ hasText: 'this is a test' });
    await expect(paragraph).toBeVisible();
    await paragraph.evaluate(element => {
      (document.activeElement as HTMLElement | null)?.blur();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let remaining = 5, node: Node | null;
      while ((node = walker.nextNode())) {
        if (remaining < node.textContent!.length) {
          getSelection()!.setBaseAndExtent(node, remaining, node, remaining);
          return;
        }
        remaining -= node.textContent!.length;
      }
      throw new Error('Missing word-start caret');
    });
    const selection = () => page.evaluate(() => getSelection()?.toString());
    for (const expected of ['is', 'this is a ', 'this is a test']) {
      await page.keyboard.press('Control+Period');
      await expect.poll(selection).toBe(expected);
    }
    for (const expected of ['this is a ', 'is', '']) {
      await page.keyboard.press('Control+Shift+Period');
      await expect.poll(selection).toBe(expected);
    }
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('slow word re-clicks restart at the word; rapid clicks and shortcuts expand to its clause', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root,'ui'), dev: true, codex: fixture.codex });
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({width: 1300, height: 900});
    await page.goto(`${app.url}/#${app.token}`);
    const text = 'The shell runs in an environment with restricted network access, and its DNS lookup for codeforces.com failed.';
    const clause = text.slice(0, text.indexOf(','));
    const index = text.indexOf('environment') + 2;
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const semicolon = 'Stored rating unavailable; current rating 800';
    await prompt.fill(semicolon);
    await caret(prompt, 9);
    for (const expected of ['rating', 'Stored rating unavailable', semicolon]) {
      await page.keyboard.press('Control+Period');
      expect(await selected(prompt)).toBe(expected);
    }
    await prompt.fill(text);
    await caret(prompt, index);
    for (const expected of ['environment', 'an environment with ', clause, text]) {
      await page.keyboard.press('Control+Period');
      expect(await selected(prompt)).toBe(expected);
    }
    await prompt.press('End');
    await prompt.press('Enter');
    const paragraph = page.locator('article.user').getByText(text, { exact: true });
    await expect(paragraph).toBeVisible();
    const point = await textPoint(paragraph, index);
    const selection = () => page.evaluate(() => document.getSelection()?.toString());
    await page.mouse.click(point.x, point.y);
    await expect.poll(selection).toBe('');
    await page.mouse.down({clickCount: 2});
    await page.mouse.up({clickCount: 2});
    await expect.poll(selection).toBe('environment');
    // A separate native single click, even after a long pause, selects the
    // same word rather than expanding by another level.
    await page.waitForTimeout(650);
    await page.mouse.click(point.x, point.y, {clickCount: 1});
    await expect.poll(selection).toBe('environment');
    await page.mouse.down({clickCount: 2});
    await page.mouse.up({clickCount: 2});
    await expect.poll(selection).toBe('an environment with ');
    let sawClause = false;
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('Control+Period');
      const value = await selection();
      if (value === clause) sawClause = true;
      if (value === text) break;
    }
    expect(sawClause).toBe(true);
    await expect.poll(selection).toBe(text);
    await page.waitForTimeout(650);
    const otherPoint = await textPoint(paragraph, index + 3);
    await page.mouse.click(otherPoint.x, otherPoint.y, {clickCount: 1});
    await expect.poll(selection).toBe('environment');
    await page.keyboard.press('Control+Shift+Period');
    await expect.poll(selection).toBe('');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('numeric identifier and nested clause sequence works in composer and actual assistant prose', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${app.url}/#${app.token}`);
    const { text, cursor, chain } = numericIdentifierExample;
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill(text);
    await caret(prompt, cursor);
    for (const expected of chain) {
      await page.keyboard.press('Control+Period');
      expect(await selected(prompt)).toBe(expected);
    }
    for (const expected of [...chain.slice(0, -1).reverse(), '']) {
      await page.keyboard.press('Control+Shift+Period');
      expect(await selected(prompt)).toBe(expected);
    }
    await prompt.fill('numeric-selection-example');
    await prompt.press('Enter');
    const paragraph = page.locator('article.assistant p').filter({ hasText: text });
    await expect(paragraph).toBeVisible();
    const point = await paragraph.evaluate((element, at) => {
      const range = document.createRange();
      range.setStart(element.firstChild!, at);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y + rect.height / 2 };
    }, cursor);
    const selection = () => page.evaluate(() => document.getSelection()?.toString());
    await page.mouse.click(point.x, point.y);
    await expect.poll(selection).toBe('');
    for (const [index, expected] of chain.entries()) {
      await page.mouse.down({ clickCount: index + 2 });
      await page.mouse.up({ clickCount: index + 2 });
      await expect.poll(selection).toBe(expected);
    }
    for (const expected of [...chain.slice(0, -1).reverse(), '']) {
      await page.keyboard.press('Control+Shift+Period');
      await expect.poll(selection).toBe(expected);
    }
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('native drag selection stays in its conversation when crossing a sidebar and resumes on reentry', async ({ page }) => {
  const fixture=await createFixture();
  const app=await createCanvasServer({port:0,cwd:fixture.cwd,dataDir:join(fixture.root,'ui'),dev:true,codex:fixture.codex});
  try {
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.setViewportSize({width:1400,height:900});
    await page.goto(`${app.url}/#${app.token}`);
    const prompt=page.getByRole('textbox',{name:'Prompt',exact:true});
    const first='For your next session, I’d revisit 2145D: rebuild it using positive run lengths.';
    const last='Finally, keep postmortems specific.';
    await prompt.fill('Earlier advice: use small exhaustive checks.\n\n'+first+'\n\n'+last);await prompt.press('Enter');
    const reply=page.locator('article.assistant').last();await expect(reply).toContainText(last);
    await page.getByRole('button',{name:'Open conversation details'}).click();
    const pane=page.locator('.conversation');await expect(pane).toBeVisible();
    const point=async (text:string,end:boolean)=>reply.getByText(text,{exact:true}).evaluate((element,end)=>{
      const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT), nodes:Text[]=[];
      while(walker.nextNode()) nodes.push(walker.currentNode as Text);
      const node=end?nodes.at(-1)!:nodes[0], range=document.createRange();range.setStart(node,end?node.length:0);range.collapse(true);
      const r=range.getBoundingClientRect();return{x:r.x+(end ? 0.5 : -0.5),y:r.y+r.height/2};
    },end);
    const read=()=>page.evaluate(()=>{
      const s=getSelection()!, pane=document.querySelector('.conversation')!;
      return {text:s.toString(),inside:pane.contains(s.anchorNode)&&pane.contains(s.focusNode),anchorOffset:s.anchorOffset,focusOffset:s.focusOffset};
    });
    const [start,end,side,body]=await Promise.all([point(first,false),point(last,true),page.locator('.sidebar').boundingBox(),pane.boundingBox()]);
    const expected=first+'\n\n'+last;
    await page.mouse.move(end.x,end.y);await page.mouse.down();
    await page.mouse.move(start.x,start.y,{steps:15});
    await expect.poll(async()=>(await read()).text).toBe(expected);
    const before=await read();
    await page.mouse.move(side!.x+side!.width-30,start.y,{steps:12});
    await expect.poll(read).toEqual(before);
    const usage=await page.locator('.usage-panel').boundingBox();
    await page.mouse.move(side!.x+side!.width-20,usage!.y+usage!.height/2,{steps:10});
    await expect.poll(read).toEqual(before);
    // Re-enter the conversation while holding the same mouse button. The
    // native anchor must survive and the focus can move again normally.
    const lastStart=await point(last,false);
    await page.mouse.move(lastStart.x,lastStart.y,{steps:15});
    await expect.poll(async()=>(await read()).text).toBe(last);
    const resumed=await read();expect(resumed.inside).toBe(true);expect(resumed.anchorOffset).toBe(before.anchorOffset);
    await page.mouse.move(side!.x+side!.width-40,lastStart.y,{steps:10});await page.mouse.up();
    await expect.poll(read).toEqual(resumed);
    // A fresh forward selection can leave through the opposite panel too.
    await page.mouse.click(start.x,start.y);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:12});
    await expect.poll(async()=>(await read()).text).toBe(expected);
    const forward=await read();
    await page.mouse.move(body!.x+body!.width+25,end.y,{steps:12});await page.mouse.up();
    await expect.poll(read).toEqual(forward);
    expect(forward.inside).toBe(true);
    // The ordinary keyboard dismissal still works after releasing outside.
    await page.keyboard.press('Escape');await expect.poll(async()=>(await read()).text).toBe('');
  } finally {await page.close();await app.close();await fixture.close();}
});
