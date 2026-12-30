import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('live tools keep their icon through completion while arrivals respect reduced motion', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const motions = async () => page.evaluate(() => {
      return (window as Window & { canvasWorkMotions?: string[] }).canvasWorkMotions ?? [];
    });
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        if (this.matches('.live-work-preview, .tool-activity')) {
          const browser = window as Window & { canvasWorkMotions?: string[] };
          (browser.canvasWorkMotions ??= []).push('arrival');
          const frames = args[0];
          if (!Array.isArray(frames) || !frames.every(frame => Object.keys(frame).every(key => key === 'opacity'))) {
            (browser.canvasWorkMotions ??= []).push('layout-animation');
          }
        }
        return animate.apply(this, args);
      };
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('long-progress-checklist');
    await prompt.press('Enter');
    const live = page.locator('.work-log[data-work-state="working"]');
    const checklist = live.getByRole('list', { name: 'Progress checklist' });
    await expect(checklist).toBeVisible();
    fixture.codex.updateProgress([
      { step: 'Run tests', status: 'inProgress' },
      { step: 'Review output', status: 'pending' },
    ]);
    await expect(checklist.getByText('Run tests')).toBeVisible();
    const session = app.agent.snapshot().state!.sessionId;
    const thread = app.agent.activeNativeThreadId(session)!;
    const countBefore = (await motions()).filter(motion => motion === 'arrival').length;
    fixture.codex.startTerminal(thread, '8101', 'npm test');
    const preview = live.locator('.live-work-preview').filter({ hasText: 'npm test' });
    await expect(preview.locator('.live-tool')).toHaveAttribute('data-tool-state', 'running');
    const icon = preview.locator('[data-tool-icon="npm"] svg');
    await expect(icon).toHaveCount(1);
    const terminal = await icon.innerHTML();
    expect(terminal).toContain('npm');
    await expect(preview.locator('[data-tool-duration]')).toHaveCount(0);
    await expect.poll(async () => (await motions()).filter(motion => motion === 'arrival').length).toBe(countBefore + 1);
    fixture.codex.finishTerminal('8101');
    await expect(preview.locator('.live-tool')).toHaveAttribute('data-tool-state', 'complete');
    await expect(preview.locator('[data-tool-duration]')).toHaveText(/s$/);
    expect(await icon.innerHTML()).toBe(terminal);
    expect((await motions()).filter(motion => motion === 'arrival')).toHaveLength(countBefore + 1);

    const seen = (await motions()).length;

    await page.emulateMedia({ reducedMotion: 'reduce' });
    fixture.codex.startTerminal(thread, '8102', 'npm run build ' + 'x'.repeat(1500));
    await expect(live.locator('.live-work-preview')).toContainText('npm script: build');
    await expect(live.locator('.live-preview-ghost')).toHaveCount(0);
    await expect(live.locator('.live-work-preview .tool-symbol svg')).toHaveCSS('animation-name', 'none');
    fixture.codex.finishTerminal('8102', false, 1);
    await expect(live.locator('.live-work-preview .live-tool')).toHaveAttribute('data-tool-state', 'error');
    expect(await live.locator('.live-work-preview [data-tool-icon="npm"] svg').innerHTML()).toBe(terminal);
    const failedPreview = live.locator('.live-work-preview .live-action');
    const failedDuration = failedPreview.locator('[data-tool-duration]');
    await expect(failedDuration).toHaveText(/s$/);
    const [previewBounds, durationBounds] = await Promise.all([failedPreview.boundingBox(), failedDuration.boundingBox()]);
    expect(durationBounds!.x + durationBounds!.width).toBeLessThanOrEqual(previewBounds!.x + previewBounds!.width + 1);
    expect((await motions()).length).toBe(seen);
    expect(await motions()).not.toContain('layout-animation');
  } finally {
    await app.close();
    await fixture.close();
  }
});

for (const planned of [false, true]) test(`replacing a completed live call after a gap preserves layout (${planned ? 'checklist' : 'plain'})`, async ({ page }) => {
  const fixture = await createFixture();
  const chat = fixture.codex.seedHistory(fixture.cwd, 12);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`${app.url}/#${app.token}`);
    await page.locator(`[data-session-path="${chat.id}"]`).click();
    await expect(page.getByText('History reply 11')).toBeVisible();
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill(planned ? 'long-progress-checklist' : 'codex-tool-activity-live');
    await prompt.press('Enter');
    const live = page.locator('.work-log[data-work-state="working"]');
    const preview = live.locator('.live-work-preview');
    await expect(preview).toContainText(planned ? 'Checking the sidebar.' : 'Fetch');
    if (planned) {
      fixture.codex.updateProgress([{ step: 'Run commands', status: 'inProgress' }, { step: 'Review', status: 'pending' }]);
      await expect(live.getByRole('list', { name: 'Progress checklist' })).toBeVisible();
    }
    const thread = app.agent.activeNativeThreadId(app.agent.snapshot().state!.sessionId)!;
    fixture.codex.startTerminal(thread, '8201', 'echo first-call');
    await expect(preview).toContainText('echo first-call');
    fixture.codex.finishTerminal('8201');
    await expect(preview.locator('.live-tool')).toHaveAttribute('data-tool-state', 'complete');
    // Let the initial arrival settle before observing the entire gap and replacement.
    await expect.poll(() => preview.evaluate(el => el.getAnimations({ subtree: true }).filter(animation => animation.id.startsWith('canvas-live-preview') || animation.id === 'canvas-tool-arrival').length)).toBe(0);
    const initial = await preview.evaluate(el => {
      const scroller = el.closest('.conversation')!;
      return { height: el.getBoundingClientRect().height, scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight };
    });
    expect(initial.height).toBeGreaterThanOrEqual(28);
    expect(initial.scrollTop).toBeGreaterThan(0);
    await page.evaluate(() => {
      type Sample = { height: number; scrollTop: number; scrollHeight: number; text: string; ghost: string; incomingOpacity: number; outgoingOpacity: number; ghostCount: number; ghostsInert: boolean; liveButtons: number };
      const browser = window as Window & { workSamples?: Sample[]; sampleFrame?: number };
      browser.workSamples = [];
      const sample = () => {
        const row = document.querySelector('.work-log[data-work-state="working"] .live-work-preview');
        const scroller = document.querySelector('.conversation')!;
        const slot = row?.parentElement;
        const ghosts = slot?.querySelectorAll<HTMLElement>('.live-preview-ghost') ?? [];
        const ghost = ghosts[0];
        const button = row?.querySelector('button.live-tool');
        browser.workSamples!.push({
          height: row?.getBoundingClientRect().height ?? 0, scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight,
          text: row?.textContent ?? '', ghost: ghost?.textContent ?? '',
          incomingOpacity: button ? Number(getComputedStyle(button).opacity) : 1,
          outgoingOpacity: ghost ? Number(getComputedStyle(ghost).opacity) : 0,
          ghostCount: ghosts.length, ghostsInert: !ghost || (ghost.inert && ghost.getAttribute('aria-hidden') === 'true' && !ghost.querySelector('[data-tool-id], button')),
          liveButtons: slot?.querySelectorAll('button.live-tool').length ?? 0,
        });
        browser.sampleFrame = requestAnimationFrame(sample);
      };
      sample();
    });
    // A genuine gap while the same turn remains active.
    await page.waitForTimeout(250);
    await expect(preview).toContainText('echo first-call');
    fixture.codex.startTerminal(thread, '8202', 'echo second-call');
    await expect(preview).toContainText('echo second-call');
    await expect(preview.locator('.live-tool')).toHaveAttribute('data-tool-state', 'running');
    await expect(live.locator(".live-preview-ghost")).toHaveCount(0);
    const samples = await page.evaluate(() => {
      const browser = window as Window & { workSamples?: { height: number; scrollTop: number; scrollHeight: number; text: string; ghost: string; incomingOpacity: number; outgoingOpacity: number; ghostCount: number; ghostsInert: boolean; liveButtons: number }[]; sampleFrame?: number };
      cancelAnimationFrame(browser.sampleFrame!);
      return browser.workSamples!;
    });
    expect(samples.some(sample => sample.text.includes('echo first-call'))).toBe(true);
    expect(samples.some(sample => sample.text.includes('echo second-call'))).toBe(true);
    // The previous call remains visible in a noninteractive paint layer
    // while the new call fades in. A one-sided fade or hard swap cannot pass.
    expect(samples.some(sample => sample.text.includes('echo second-call') && sample.ghost.includes('echo first-call') &&
      sample.incomingOpacity > 0 && sample.incomingOpacity < 1 && sample.outgoingOpacity > 0 && sample.outgoingOpacity < 1)).toBe(true);
    expect(samples.every(sample => sample.ghostCount <= 1 && sample.ghostsInert && sample.liveButtons === 1)).toBe(true);
    expect(Math.min(...samples.map(sample => sample.height))).toBeGreaterThanOrEqual(initial.height - 1);
    expect(Math.max(...samples.map(sample => Math.abs(sample.scrollHeight - initial.scrollHeight)))).toBeLessThanOrEqual(1);
    expect(Math.max(...samples.map(sample => Math.abs(sample.scrollTop - initial.scrollTop)))).toBeLessThanOrEqual(1);
    fixture.codex.finishTerminal('8202');
    await expect(preview.locator('.live-tool')).toHaveAttribute('data-tool-state', 'complete');
    await live.getByTitle('Show activity').click();
    await expect(live.locator('.tool-block > summary').filter({ hasText: 'echo first-call' })).toHaveCount(1);
    await expect(live.locator('.tool-block > summary').filter({ hasText: 'echo second-call' })).toHaveCount(1);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('one-call Working and Worked disclosures transition from their actual current height', async ({ page }) => {
  const fixture = await createFixture();
  const chat = fixture.codex.seedHistory(fixture.cwd, 12);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`${app.url}/#${app.token}`);
    await page.locator(`[data-session-path="${chat.id}"]`).click();
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('single-tool-live');
    await prompt.press('Enter');
    const log = page.locator('.work-log');
    const header = log.locator('.work-log-toggle');
    await expect(log.locator('.live-work-preview')).toContainText('echo single-call');

    // Sample the entire disclosure transition rather than only its settled DOM.
    async function transition(open: boolean) {
      const before = await log.evaluate(el => ({ height: el.getBoundingClientRect().height, top: el.getBoundingClientRect().top }));
      await page.evaluate(() => {
        type Geometry = { height: number; top: number };
        const browser = window as Window & { disclosureSamples?: Geometry[]; disclosureFrame?: number };
        browser.disclosureSamples = [];
        function sample() {
          const el = document.querySelector('.work-log')!;
          browser.disclosureSamples!.push({ height: el.getBoundingClientRect().height, top: el.getBoundingClientRect().top });
          browser.disclosureFrame = requestAnimationFrame(sample);
        }
        sample();
      });
      await header.click();
      await expect(header).toHaveAttribute('aria-expanded', String(open));
      await page.waitForTimeout(260);
      const frames = await page.evaluate(() => {
        const browser = window as Window & { disclosureSamples?: { height: number; top: number }[]; disclosureFrame?: number };
        cancelAnimationFrame(browser.disclosureFrame!);
        return browser.disclosureSamples!;
      });
      const after = await log.evaluate(el => ({ height: el.getBoundingClientRect().height, top: el.getBoundingClientRect().top }));
      const low = Math.min(before.height, after.height), high = Math.max(before.height, after.height);
      expect(Math.min(...frames.map(f => f.height))).toBeGreaterThanOrEqual(low - 1);
      expect(Math.max(...frames.map(f => f.height))).toBeLessThanOrEqual(high + 1);
      // At the tail, the bottom edge stays fixed after ResizeObserver corrects
      // the scroll position. rAF samples precede that correction in each frame.
      expect(Math.abs(after.top + after.height - before.top - before.height)).toBeLessThanOrEqual(1);
      await expect.poll(() => log.evaluate(el => {
        const scroller = el.closest('.conversation')!;
        return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
      })).toBeLessThan(2);
      if (high - low > 10) {
        expect(frames.some(f => f.height > low + 2 && f.height < high - 2)).toBe(true);
      }
      return after.height - before.height;
    }

    expect(Math.abs(await transition(true))).toBeLessThanOrEqual(1);
    await expect(log.locator('.tool-block > summary')).toContainText('echo single-call');
    expect(Math.abs(await transition(false))).toBeLessThanOrEqual(1);
    await expect(log.locator('.live-work-preview')).toContainText('echo single-call');
    fixture.releaseThoughts();
    await expect(header).toHaveText(/^Worked/);
    await expect(log.locator('.live-work-preview')).toHaveCount(0);
    expect(await transition(true)).toBeGreaterThan(10);
    await expect(log.locator('.tool-block > summary')).toContainText('echo single-call');
    expect(await transition(false)).toBeLessThan(-10);
  } finally {
    await app.close();
    await fixture.close();
  }
});

for (const planned of [false, true]) test(`current tool opens a stable live inspector (${planned ? 'checklist' : 'plain'})`, async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill(planned ? 'long-progress-checklist' : 'single-tool-live');
    await prompt.press('Enter');
    const live = page.locator('.work-log[data-work-state="working"]');
    await expect(live.locator('.live-work-preview')).toBeVisible();
    if (planned) fixture.codex.updateProgress([{ step:'Run commands', status:'inProgress' }, { step:'Review', status:'pending' }]);
    const thread = app.agent.activeNativeThreadId(app.agent.snapshot().state!.sessionId)!;
    fixture.codex.startTerminal(thread, '9301', 'cargo test');
    const preview = live.locator('button.live-tool');
    await expect(preview).toContainText('Rust tests');
    await expect(live.getByTitle('Show activity')).toHaveAttribute('aria-expanded','false');
    const initial = await live.boundingBox();
    await preview.click();
    const overlay = page.getByRole('dialog', { name:'Expanded tool call' });
    await expect(overlay).toBeVisible();
    await expect(overlay.locator('.tool-arguments')).toHaveText('cargo test');
    await expect(overlay.getByText('Waiting for output…')).toBeVisible();
    await expect(live.getByTitle('Show activity')).toHaveAttribute('aria-expanded','false');
    expect(Math.abs((await live.boundingBox())!.height - initial!.height)).toBeLessThan(1);
    fixture.codex.terminalOutput('9301','   Compiling demo\n');
    await expect(overlay.getByRole('region',{name:'Command output'})).toContainText('Compiling demo');
    fixture.codex.finishTerminal('9301');
    await expect(overlay.getByRole('region',{name:'Command output'})).toHaveText('fixture command finished');
    fixture.codex.startTerminal(thread, '9302', 'echo next-call');
    await expect(preview).toContainText('echo next-call');
    await expect(overlay.locator('.tool-arguments')).toHaveText('cargo test');
    await expect(overlay.getByRole('region',{name:'Command output'})).toHaveText('fixture command finished');
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    await preview.click();
    await expect(overlay.locator('.tool-arguments')).toHaveText('echo next-call');
    fixture.codex.finishTerminal('9302');
    fixture.releaseThoughts();
    await expect(live).toHaveCount(0);
    await expect(overlay.locator('.tool-arguments')).toHaveText('echo next-call');
    await expect(overlay.getByRole('region',{name:'Command output'})).toHaveText('fixture command finished');
    await overlay.getByRole('button', { name:'Close expanded view' }).click();
    await expect(overlay).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});
