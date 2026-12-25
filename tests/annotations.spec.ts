import { test, expect } from '@playwright/test';
import { newUnsortedChat } from './browser-helpers.ts';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { splitAnnotatedPrompt } from '../server/input.ts';

test('sent annotations sit above unchanged message text and survive reopening', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const send = page.getByRole('button', { name: 'Send prompt', exact: true });
    const seed = 'First excerpt and second excerpt. Another second excerpt.';
    await prompt.fill(seed);
    await send.click();
    const original = page.getByText(`Fixture reply: ${seed}`, { exact: true });
    await expect(original).toBeVisible();

    for (const [quote, comment] of [['First excerpt', 'Clarify the first part.'], ['second excerpt', 'Give the second part an example.']]) {
      const narrow = quote === 'second excerpt';
      if (narrow) await page.setViewportSize({ width: 390, height: 844 });
      await original.evaluate((node, text) => {
        const value = node.firstChild!;
        const start = value.textContent!.lastIndexOf(text);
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
    await newUnsortedChat(page);
    await expect(sent).toHaveCount(0);
    await page.getByRole('button', { name: /^First excerpt and second excerpt\./ }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expectCards();
    const jump = sent.getByRole('button', { name: /second excerpt.*Give the second part an example/ });
    await jump.focus();
    await jump.press('Enter');
    const flash = () => page.evaluate(() => {
      const active = CSS.highlights.get('canvas-sent-annotation');
      const range = active && [...active][0] as Range | undefined;
      return {
        quote: range?.toString(),
        before: range?.startContainer.textContent?.slice(0, range.startOffset),
        alpha: Number(document.querySelector<HTMLElement>('.conversation')!.style.getPropertyValue('--sent-annotation-alpha')),
      };
    });
    await expect.poll(flash).toEqual({ quote: 'second excerpt', before: 'Fixture reply: First excerpt and second excerpt. Another ', alpha: 1 });
    await expect.poll(async () => (await flash()).alpha, { intervals: [30, 50, 80] }).toBeLessThan(1);
    expect((await flash()).alpha).toBeGreaterThan(0);
    await expect.poll(async () => (await flash()).quote).toBeUndefined();
    await jump.press('Enter');
    await expect.poll(async () => (await flash()).alpha).toBe(1);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('sent annotations from older chats load earlier history and scroll smoothly to the quote', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const chat = fixture.codex.seedHistory(fixture.cwd, 80);
    await app.agent.open({ path: chat.path });
    await app.agent.command(chat.id, { type: 'prompt', message: 'Follow up on the first reply.', annotations: [
      { quote: 'History reply 0', comment: 'This is from before the current page.', source: 'Codex message · 1' },
    ] });
    await page.goto(`${app.url}/#${app.token}`);
    const jump = page.getByRole('button', { name: /History reply 0.*This is from before the current page/ });
    await expect(jump).toBeVisible();
    await expect(page.getByRole('article', { name: 'Codex message' }).getByText('History reply 0', { exact: true })).toHaveCount(0);
    await page.locator('.conversation').evaluate(element => {
      const scroll = element.scrollTo.bind(element);
      element.scrollTo = (options?: ScrollToOptions | number, y?: number) => {
        if (typeof options === 'number') scroll(options, y!);
        else {
          element.setAttribute('data-test-scroll-behavior', options?.behavior ?? '');
          scroll(options);
        }
      };
    });
    await jump.click();
    await expect(page.locator('.conversation')).toHaveAttribute('data-test-scroll-behavior', 'smooth');
    const highlightedInView = () => page.evaluate(() => {
      const range = [...(CSS.highlights.get('canvas-sent-annotation') ?? [])][0] as Range | undefined;
      const excerpt = range?.getBoundingClientRect(), pane = document.querySelector('.conversation')!.getBoundingClientRect();
      return excerpt && excerpt.top >= pane.top && excerpt.bottom <= pane.bottom ? range?.toString() : undefined;
    });
    await expect.poll(highlightedInView, { intervals: [30, 50, 100] }).toBe('History reply 0');
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('sent cards share rows and each row aligns with the message’s right edge', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.setViewportSize({ width: 1050, height: 850 });
    const opened = await app.agent.open({ cwd: fixture.cwd });
    await app.agent.command(opened.state!.sessionId, { type: 'prompt', message: 'Use the annotations above.', annotations: [
      ...Array.from({ length: 5 }, (_, index) => ({ quote: `Excerpt ${index + 1}`, comment: 'Keep this example compact and readable.', source: 'Codex message · 1' })),
    ] });
    await page.goto(`${app.url}/#${app.token}`);
    const list = page.getByRole('list', { name: 'Sent annotations' });
    await expect(list.getByRole('listitem')).toHaveCount(5);
    async function measure() {
      return list.evaluate(element => {
        const right = element.parentElement!.querySelector('.annotated-message-body')!.getBoundingClientRect().right;
        const rows: Record<number, { right: number; count: number }> = {};
        for (const item of element.querySelectorAll('.sent-annotation')) {
          const rect = item.getBoundingClientRect();
          rows[rect.top] = { right: rect.right, count: 1 + (rows[rect.top]?.count ?? 0) };
        }
        return { right, rows: Object.values(rows) };
      });
    }
    const desktop = await measure();
    expect(desktop.rows.length).toBeGreaterThan(1);
    expect(desktop.rows.some(row => row.count > 1)).toBe(true);
    for (const row of desktop.rows) expect(row.right).toBeCloseTo(desktop.right, 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await measure()).rows.length).toBeGreaterThan(desktop.rows.length);
    const mobile = await measure();
    for (const row of mobile.rows) expect(row.right).toBeCloseTo(mobile.right, 0);
  } finally { await app.close(); await fixture.close(); }
});

test('edit a sent annotation at its original highlight and resend the annotation-only turn', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.setViewportSize({ width: 1250, height: 850 });
    const chat = fixture.codex.seedHistory(fixture.cwd, 80);
    await app.agent.open({ path: chat.path });
    const notes = [
      { quote: 'History reply 0', comment: 'Original annotation.', source: 'Codex message · 1' },
      { quote: 'History reply 1', comment: 'Keep this one.', source: 'Codex message · 3' },
    ];
    await app.agent.command(chat.id, { type: 'prompt', message: '', annotations: notes });
    await page.goto(`${app.url}/#${app.token}`);
    const list = page.getByRole('list', { name: 'Sent annotations' });
    const card = list.getByRole('listitem').first();
    await expect(card).toContainText(notes[0].comment);
    const edit = card.getByRole('button', { name: 'Edit annotation 1', exact: true });
    await card.hover();
    const [target, pencil] = await Promise.all([card.boundingBox(), edit.boundingBox()]);
    expect(pencil!.x).toBeGreaterThanOrEqual(target!.x);
    expect(pencil!.x + pencil!.width).toBeLessThanOrEqual(target!.x + target!.width);
    expect(await list.locator('..').getByRole('button', { name: 'Rewrite message' }).count()).toBe(0);

    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('thinking-live');
    await page.getByRole('button', { name: 'Send prompt', exact: true }).click();
    await expect(page.getByText('streaming', { exact: true })).toBeVisible();
    const beforeEdit = fixture.requests.length;
    const editCalls = () => fixture.requests.slice(beforeEdit).map(request => request.method)
      .filter(method => method === 'turn/interrupt' || method === 'thread/fork');
    await card.hover();
    await edit.click();
    const editor = page.getByRole('dialog', { name: 'Edit annotation', exact: true });
    const field = editor.getByRole('textbox', { name: 'Comment', exact: true });
    await expect(field).toHaveValue(notes[0].comment);
    await expect(field).toBeFocused();
    await expect(editor.locator('blockquote')).toHaveText(notes[0].quote);
    await expect.poll(() => page.evaluate(() => {
      const range = [...(CSS.highlights.get('canvas-annotation-selection') ?? [])][0] as Range | undefined;
      const excerpt = range?.getBoundingClientRect(), pane = document.querySelector('.conversation')!.getBoundingClientRect();
      return excerpt && excerpt.top >= pane.top && excerpt.bottom <= pane.bottom ? range?.toString() : undefined;
    })).toBe(notes[0].quote);
    await field.fill('A cancelled edit');
    await field.press('Escape');
    await expect(editor).toHaveCount(0);
    await expect(card).toContainText(notes[0].comment);
    expect(editCalls()).toEqual([]);
    expect(app.agent.view.transcript.busy).toBe(true);
    await card.hover();
    await edit.click();
    await field.fill('Revised annotation.');
    await field.press('End');
    await field.press('Shift+Enter');
    await field.press('End');
    await expect(editor.getByRole('button', { name: 'Send prompt', exact: true })).toBeEnabled();
    expect(editCalls()).toEqual([]);
    await field.press('Enter');
    await expect(editor).toHaveCount(0);
    await expect(list.getByRole('listitem').first()).toContainText('Revised annotation.');
    await expect(list.getByRole('listitem').nth(1)).toContainText(notes[1].comment);
    const envelope = fixture.requests.filter(request => request.method === 'turn/start').at(-1)?.params as { input: { text: string }[] };
    expect(splitAnnotatedPrompt(envelope.input[0].text)).toMatchObject({
      message: '', annotations: [{ ...notes[0], comment: 'Revised annotation.' }, notes[1]],
    });
    expect(editCalls()).toEqual(['turn/interrupt', 'thread/fork']);
    expect(app.agent.view.state?.sessionId).toBe(chat.id);
    await expect(page.getByText('thinking-live', { exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('list', { name: 'Sent annotations' }).getByRole('listitem').first()).toContainText('Revised annotation.');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('edit and resend even when the saved quote can no longer be located', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const chat = fixture.codex.seedHistory(fixture.cwd, 1);
    await app.agent.open({ path: chat.path });
    const note = { quote: 'Unavailable excerpt', comment: 'Old comment', source: 'Codex message · 1' };
    await app.agent.command(chat.id, { type: 'prompt', message: 'Keep this prompt', annotations: [note] });
    await page.goto(`${app.url}/#${app.token}`);
    const card = page.getByRole('list', { name: 'Sent annotations' }).getByRole('listitem');
    await card.hover();
    await card.getByRole('button', { name: 'Edit annotation 1' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit annotation' });
    const comment = editor.getByRole('textbox', { name: 'Comment' });
    await expect(comment).toHaveValue(note.comment);
    await expect(editor.locator('blockquote')).toHaveText(note.quote);
    await comment.fill('New comment');
    await editor.getByRole('button', { name: 'Send prompt', exact: true }).click();
    await expect(card).toContainText('New comment');
    const envelope = fixture.requests.filter(request => request.method === 'turn/start').at(-1)?.params as { input: { text: string }[] };
    expect(splitAnnotatedPrompt(envelope.input[0].text)).toMatchObject({
      message: 'Keep this prompt', annotations: [{ ...note, comment: 'New comment' }],
    });
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('outside click and Escape dismiss annotation UI without sending or collapsing other work', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({port:0,cwd:fixture.cwd,dataDir:join(fixture.root,'ui'),dev:true,codex:fixture.codex});
  try {
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox',{name:'Prompt',exact:true});
    await prompt.fill('use-tool dismissal example'); await prompt.press('Enter');
    const source = page.getByText('Fixture reply: use-tool dismissal example',{exact:true});
    await expect(source).toBeVisible();
    const log = page.locator('.work-log-toggle'); await log.click();
    await expect(log).toHaveAttribute('aria-expanded','true');
    const button = page.getByRole('button',{name:'Annotate selected text'});
    const editor = page.getByRole('dialog',{name:'Add annotation'});
    const field = editor.getByRole('textbox',{name:'Comment'});
    const select = async () => {
      await source.evaluate(element=>{
        (document.activeElement as HTMLElement)?.blur();
        const node=element.firstChild!, start=node.textContent!.indexOf('dismissal');
        getSelection()!.setBaseAndExtent(node,start,node,start+'dismissal'.length);
      });
      await expect(button).toBeVisible();
    };
    const cleared = async () => {
      await expect(editor).toHaveCount(0); await expect(button).toHaveCount(0);
      await expect.poll(()=>page.evaluate(()=>getSelection()?.toString())).toBe('');
      await expect.poll(()=>page.evaluate(()=>CSS.highlights.has('canvas-annotation-selection'))).toBe(false);
      await expect(log).toHaveAttribute('aria-expanded','true');
      expect(fixture.requests.filter(r=>r.method==='turn/start')).toHaveLength(1);
      expect(fixture.requests.filter(r=>r.method==='turn/interrupt')).toHaveLength(0);
    };
    await select(); await page.keyboard.press('Escape'); await cleared();
    await select(); await button.click(); await field.fill('Do not send me'); await field.click(); await expect(editor).toBeVisible();
    await prompt.click(); await cleared(); await expect(prompt).toBeFocused();
    await select(); await page.keyboard.press('Enter'); await expect(field).toBeFocused();
    await expect(editor.locator('blockquote')).toHaveText('dismissal');
    await field.fill('Cancel by Escape'); await page.keyboard.press('Escape'); await cleared();
    // No draft annotation leaked into the composer.
    await expect(page.locator('.annotation-card')).toHaveCount(0);
    // A second Escape dismisses the log, not the conversation.
    await page.keyboard.press('Escape'); await expect(log).toHaveAttribute('aria-expanded','false');
  } finally {await page.close();await app.close();await fixture.close();}
});

test('annotation tooltip sits adjacent to the highlighted line using its measured height', async ({ page }) => {
  const fixture=await createFixture();
  const app=await createCanvasServer({port:0,cwd:fixture.cwd,dataDir:join(fixture.root,'ui'),dev:true,codex:fixture.codex});
  try {
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.setViewportSize({width:1200,height:800});
    await page.goto(`${app.url}/#${app.token}`);
    const prompt=page.getByRole('textbox',{name:'Prompt',exact:true});
    const text='Several words to annotate.\n\n'+Array.from({length:16},(_,i)=>`Paragraph ${i+1} contains more context.`).join('\n\n');
    await prompt.fill(text);await prompt.press('Enter');
    const phrase=page.locator('article.assistant p').filter({hasText:'Several words to annotate.'});
    await phrase.scrollIntoViewIfNeeded();await expect(phrase).toBeVisible();
    await phrase.evaluate(element=>{
      (document.activeElement as HTMLElement)?.blur();
      const node=element.firstChild!, start=node.textContent!.indexOf('Several words');
      getSelection()!.setBaseAndExtent(node,start,node,start+'Several words'.length);
    });
    await page.getByRole('button',{name:'Annotate selected text'}).click();
    await page.getByRole('textbox',{name:'Comment',exact:true}).fill('id rather not.');
    await page.getByRole('button',{name:'Add annotation',exact:true}).click();
    const region=page.locator('.conversation');
    for (const offset of [0, -90]) {
      // Place the highlighted line toward the bottom half of the pane, where
      // the old nominal 300px estimate jumped hundreds of pixels upward.
      await region.evaluate((el,offset)=>{
        const line=[...(CSS.highlights.get('canvas-annotations')??[])][0] as Range;
        const r=line.getBoundingClientRect(), pane=el.getBoundingClientRect();
        el.scrollTop+=r.top-(pane.bottom-120-offset);
      },offset);
      // Scroll listeners deliberately hide the old hover. Wait until the
      // browser has painted the new position before entering the highlight.
      await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      const hit=await page.evaluate(()=>{
        const rect=([...CSS.highlights.get('canvas-annotations')!][0] as Range).getBoundingClientRect();
        return {x:rect.left+rect.width/2,y:rect.top+rect.height/2};
      });
      await page.mouse.move(hit.x,hit.y);
      const tip=page.getByRole('tooltip');await expect(tip).toHaveText('id rather not.');
      const geometry=()=>page.evaluate(()=>{
        const r=([...CSS.highlights.get('canvas-annotations')!][0] as Range).getBoundingClientRect();
        const t=document.querySelector('.annotation-tooltip')!.getBoundingClientRect(), pane=document.querySelector('.conversation')!.getBoundingClientRect();
        return {gap:Math.max(r.top-t.bottom,t.top-r.bottom),height:t.height,inside:t.top>=pane.top&&t.bottom<=pane.bottom};
      });
      await expect.poll(async()=>Math.abs((await geometry()).gap-8)).toBeLessThan(1.1);
      const actual=await geometry();expect(actual.height).toBeLessThan(70);expect(actual.inside).toBe(true);
      await page.mouse.move(10,10);await expect(tip).toHaveCount(0);
    }
  } finally {await page.close();await app.close();await fixture.close();}
});

test('Escape dismisses a fullscreen code annotation before the fullscreen itself', async ({ page }) => {
  const fixture=await createFixture();
  const app=await createCanvasServer({port:0,cwd:fixture.cwd,dataDir:join(fixture.root,'ui'),dev:true,codex:fixture.codex});
  try {
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(`${app.url}/#${app.token}`);
    const prompt=page.getByRole('textbox',{name:'Prompt',exact:true});
    await prompt.fill('Before code.\n\n```cpp\nint value = 42;\n```\n\nAfter code.');await prompt.press('Enter');
    const block=page.locator('article.assistant [data-streamdown="code-block"]');
    await expect(block.locator('code')).toContainText('value');
    await block.getByRole('button',{name:'Expand code block'}).click();
    const fullscreen=page.locator('[data-box-expanded]:popover-open');await expect(fullscreen).toBeVisible();
    const select=async()=>{
      await expect(fullscreen.locator('code')).toContainText('value');
      await expect(fullscreen.locator('code span[style]').first()).toBeVisible();
      await fullscreen.locator('code').evaluate(element=>{
        (document.activeElement as HTMLElement)?.blur();
        const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
        while(walker.nextNode()){
          const node=walker.currentNode,start=node.textContent!.indexOf('value');
          if(start>=0){getSelection()!.setBaseAndExtent(node,start,node,start+5);return;}
        }
        throw new Error('Code selection missing');
      });
      await expect(page.getByRole('button',{name:'Annotate selected text'})).toBeVisible();
    };
    await select();await page.keyboard.press('Escape');await expect(fullscreen).toBeVisible();
    await expect(page.getByRole('button',{name:'Annotate selected text'})).toHaveCount(0);
    await select();await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox',{name:'Comment',exact:true})).toBeFocused();
    await page.getByRole('textbox',{name:'Comment',exact:true}).fill('Cancel this');
    await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name:'Add annotation'})).toHaveCount(0);
    await expect(fullscreen).toBeVisible();
    await page.keyboard.press('Escape');await expect(fullscreen).toHaveCount(0);
    expect(fixture.requests.filter(r=>r.method==='turn/start')).toHaveLength(1);
  } finally {await page.close();await app.close();await fixture.close();}
});
