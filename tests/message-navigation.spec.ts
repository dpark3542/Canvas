import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('conversation arrows jump only between user messages, including across a history page', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex, dev: true });
  try {
    const chat = seedHistory(fixture.codex, fixture.cwd, 100).path;
    await app.agent.open({ path: chat });
    await page.goto(`${app.url}/#${app.token}`);
    const session = page.getByLabel('Conversation', { exact: true });
    const messages = session.getByRole('article', { name: 'You message', exact: true });
    await expect(messages.last()).toHaveText('History prompt 99');
    const start = await messages.first().innerText();
    const number = Number(start.match(/\d+$/)![0]);
    expect(number).toBeGreaterThan(0);

    const message = (n: number) => messages.filter({ has: page.getByText(`History prompt ${n}`, { exact: true }) });
    async function expectAtReadingLine(target: ReturnType<typeof message>) {
      await expect.poll(() => target.evaluate(node => {
        const pane = node.closest('.conversation')!;
        return Math.round(node.getBoundingClientRect().top - pane.getBoundingClientRect().top);
      })).toBe(16);
    }

    // Reading from midway through the loaded page, skip agent replies.
    await message(number + 4).evaluate(node => {
      const pane = node.closest<HTMLElement>('.conversation')!;
      pane.scrollTop += node.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16;
      pane.focus({ preventScroll: true });
    });
    await session.press('ArrowUp');
    await expectAtReadingLine(message(number + 3));
    await session.press('ArrowDown');
    await expectAtReadingLine(message(number + 4));

    // Each key targets exactly one previous message even while visual
    // movement is in progress. The next paint must be intermediate.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const motion = await session.evaluate(async pane => {
      const origin = pane.scrollTop;
      pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return { origin, intermediate: pane.scrollTop };
    });
    await expectAtReadingLine(message(number + 2));
    const end = await session.evaluate(pane => pane.scrollTop);
    expect(motion.intermediate).toBeLessThan(motion.origin);
    expect(motion.intermediate).toBeGreaterThan(end);
    await session.press('ArrowDown');
    await session.press('ArrowDown');
    await expectAtReadingLine(message(number + 4));

    const scroll = () => session.evaluate(element => element.scrollTop);
    const priorScroll = await scroll();
    const composer = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await composer.fill('draft');
    await composer.press('ArrowUp');
    await composer.press('ArrowDown');
    expect(await scroll()).toBe(priorScroll);

    // A previous message just outside the loaded page is fetched and scrolled to.
    await session.evaluate(node => { node.scrollTop = 0; });
    await expect.poll(scroll).toBe(0);
    await session.press('ArrowUp');
    await expectAtReadingLine(message(number - 1));
    await session.press('ArrowDown');
    await expectAtReadingLine(message(number));

    const sessionId = app.agent.view.state!.sessionId;
    const comment = 'Annotation-only navigation target.';
    await app.agent.command(sessionId, { type: 'prompt', message: '', annotations: [
      { quote: 'History reply 99', comment, source: 'Codex message · 199' },
    ] });
    const annotationOnly = messages.filter({ hasText: comment });
    await expect(annotationOnly).toHaveCount(1);
    await expect.poll(() => app.agent.view.transcript.busy).toBe(false);
    // Put enough content after the annotation to be able to align it at the top.
    await app.agent.command(sessionId, { type: 'prompt', message: Array.from({ length: 36 }, (_, i) => `Next message, paragraph ${i}.`).join('\n\n') });
    const later = messages.last();
    await expect(later).toContainText('Next message, paragraph 35.');
    await later.evaluate(node => {
      const pane = node.closest<HTMLElement>('.conversation')!;
      pane.scrollTop += node.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16;
    });
    await expectAtReadingLine(later);
    await session.press('ArrowUp');
    await expectAtReadingLine(annotationOnly);
    await session.press('ArrowDown');
    await expectAtReadingLine(later);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
