import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('only a long run shows one progress checklist, with finished work collapsed', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const live = page.locator('.work-log[data-work-state="working"]');
    const checklist = page.getByRole('list', { name: 'Progress checklist' });
    await prompt.fill('short-progress-checklist');
    await prompt.press('Enter');
    await expect(live.getByText('Checking the sidebar.')).toBeVisible();
    await expect(checklist).toHaveCount(0);
    expect(fixture.codex.progressInjections).toHaveLength(0);
    fixture.releaseThoughts();
    await expect(live).toHaveCount(0);
    await prompt.fill('long-progress-checklist');
    await prompt.press('Enter');
    await expect(live).toHaveCount(1);
    await expect(live.getByRole('list', { name: 'Progress checklist' })).toBeVisible();
    await expect(checklist).toHaveCSS('animation-name', 'surface-reveal');
    expect(fixture.codex.progressInjections).toHaveLength(1);
    expect(fixture.requests.filter(({ method }) => method === 'turn/start')).toHaveLength(2);
    await expect(live.getByRole('button', { name: /^Working for .+…$/ })).toBeVisible();
    await expect(checklist.locator('[data-step-status="inProgress"] .live-work-preview')).toHaveText('Checking the sidebar.');
    await expect(checklist.getByRole('listitem')).toHaveCount(2);
    await expect(checklist.locator('[data-step-status="inProgress"]')).toContainText('Review the diff');
    fixture.codex.addProgressCommand('git diff --check');
    await expect(checklist.locator('[data-step-status="inProgress"] .live-work-preview')).toContainText('Viewed diff');
    fixture.codex.addProgressProse('The diff is ready.');
    fixture.codex.updateProgress([
      { step: 'Reproduce the session reorder bug', status: 'completed' },
      { step: 'Fix drag activation', status: 'completed' },
      { step: 'Run browser tests', status: 'inProgress' },
      { step: 'Review the diff', status: 'completed' },
      { step: 'Verify on Windows', status: 'pending' },
    ]);
    fixture.codex.addProgressCommand('npm test');
    await expect(checklist.locator('[data-step-status="inProgress"]')).toContainText('Run browser tests');
    await expect(checklist.locator('[data-step-status="inProgress"] .live-work-preview')).toContainText('npm test');
    expect(await checklist.getByRole('listitem').evaluateAll(rows => rows.map(row => row.getAttribute('data-step-status'))))
      .toEqual(['completed', 'completed', 'inProgress', 'pending']);
    await expect(checklist.locator('[data-step-status="completed"] .status-badge.indicator-read')).toHaveCount(2);
    await expect(checklist.locator('[data-step-status="inProgress"] .status-badge.indicator-working')).toHaveCount(1);
    await expect(checklist.locator('[data-step-status="pending"] .status-badge.indicator-open')).toHaveCount(1);
    await expect(checklist.locator('[data-step-status="completed"] .progress-step-duration')).toHaveCount(2);
    await expect(checklist.locator('[data-step-status="inProgress"] .progress-step-duration')).toHaveCount(1);
    await expect(checklist).toHaveCount(1);
    if (process.env.CANVAS_TEST_PROGRESS_COLLAPSED_SCREENSHOT) await live.screenshot({ path: process.env.CANVAS_TEST_PROGRESS_COLLAPSED_SCREENSHOT });
    const disclosure = live.getByRole('button', { name: /^Working for .+…$/ });
    await disclosure.click();
    await expect(checklist.getByRole('listitem').filter({ hasText: 'Review the diff' }).locator('.progress-step-activity')).toContainText('Viewed diff');
    await expect(checklist.locator('[data-step-status="inProgress"] .progress-step-activity')).toContainText('npm test');
    const expandedActivity = checklist.locator('[data-step-status="inProgress"] .progress-step-activity').first();
    await expect(expandedActivity).toBeVisible();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(expandedActivity).toHaveCSS('animation-name', 'none');
    await expect(checklist).toHaveCSS('animation-name', 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    if (process.env.CANVAS_TEST_PROGRESS_SCREENSHOT) await live.screenshot({ path: process.env.CANVAS_TEST_PROGRESS_SCREENSHOT });
    await disclosure.click();
    fixture.releaseThoughts();
    await expect(live).toHaveCount(0);
    await expect(checklist).toHaveCount(0);
    await page.getByRole('button', { name: /^Worked/ }).last().click();
    await expect(page.getByRole('button', { name: /^Worked for / }).last()).toBeVisible();
    await expect(checklist.getByRole('listitem')).toHaveCount(4);
    await expect(checklist.getByText('Not completed:', { exact: true })).toHaveCount(2);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('one checkmark owns each simultaneous completion, without dropping or duplicating tool calls', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('long-progress-checklist');
    await prompt.press('Enter');
    const working = page.locator('.work-log[data-work-state="working"]');
    const checklist = page.getByRole('list', { name: 'Progress checklist' });
    await expect(checklist.getByText('Review the diff')).toBeVisible();
    fixture.codex.updateProgress([
      { step: 'Gather evidence', status: 'pending' },
      { step: 'Write tests', status: 'pending' },
      { step: 'Verify output', status: 'pending' },
    ]);
    await expect(checklist.getByText('Gather evidence')).toBeVisible();
    fixture.codex.addProgressCommand('inspect-batch');
    await expect(working.locator('.live-work-preview')).toContainText('inspect-batch');
    fixture.codex.addProgressCommand('exercise-batch');
    await expect(working.locator('.live-work-preview')).toContainText('exercise-batch');
    fixture.codex.updateProgress([
      { step: 'Gather evidence', status: 'completed' },
      { step: 'Write tests', status: 'completed' },
      { step: 'Verify output', status: 'inProgress' },
    ]);
    const batch = checklist.getByRole('listitem').filter({ hasText: 'Gather evidence; Write tests' });
    await expect(batch.locator('.indicator-read')).toHaveCount(1);
    fixture.codex.addProgressCommand('verify-single');
    await expect(working.locator('.live-work-preview')).toContainText('verify-single');
    await working.getByTitle('Show activity').click();

    const verify = async () => {
      await expect(batch.locator('.tool-block')).toHaveCount(4);
      await expect(batch.locator('.tool-block > summary').nth(0)).toContainText('check sidebar');
      await expect(batch.locator('.tool-block > summary').nth(1)).toContainText('check browser');
      await expect(batch.locator('.tool-block > summary').nth(2)).toContainText('inspect-batch');
      await expect(batch.locator('.tool-block > summary').nth(3)).toContainText('exercise-batch');
      const single = checklist.getByRole('listitem').filter({ hasText: 'Verify output' });
      await expect(single.locator('.tool-block')).toHaveCount(1);
      await expect(single.locator('.tool-block > summary')).toContainText('verify-single');
      const log = page.locator('.work-log').filter({ has: checklist });
      await expect(log.getByRole('group', { name: 'Unassigned activity' })).toHaveCount(0);
      await expect(checklist.locator('li .tool-block')).toHaveCount(5);
      const ids = await log.locator('.tool-block[data-tool-id]').evaluateAll(rows => rows.map(row => row.getAttribute('data-tool-id')));
      expect(ids).toHaveLength(5);
      expect(new Set(ids).size).toBe(ids.length);
    };
    await verify();
    fixture.codex.updateProgress([
      { step: 'Gather evidence', status: 'completed' },
      { step: 'Write tests', status: 'completed' },
      { step: 'Verify output', status: 'completed' },
    ]);
    fixture.releaseThoughts();
    await expect(working).toHaveCount(0);
    if (!(await checklist.isVisible())) await page.getByRole('button', { name: /^Worked/ }).last().click();
    await expect(checklist.locator('.indicator-read')).toHaveCount(2);
    await verify();
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('concurrent native plan steps are one active group and own the live preview', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('long-progress-checklist');
    await prompt.press('Enter');
    const live = page.locator('.work-log[data-work-state="working"]');
    const checklist = live.getByRole('list', { name: 'Progress checklist' });
    await expect(checklist).toBeVisible();
    fixture.codex.updateProgress([
      { step: 'Document the plan', status: 'inProgress' },
      { step: 'Implement state', status: 'pending' },
      { step: 'Expand coverage', status: 'pending' },
      { step: 'Verify', status: 'pending' },
    ]);
    await expect(checklist.locator('[data-step-status="inProgress"]')).toContainText('Document the plan');
    fixture.codex.addProgressCommand('git diff --check');
    await expect(checklist.locator('[data-step-status="inProgress"] .live-work-preview')).toContainText('Viewed diff');
    fixture.codex.updateProgress([
      { step: 'Document the plan', status: 'completed' },
      { step: 'Implement state', status: 'inProgress' },
      { step: 'Expand coverage', status: 'inProgress' },
      { step: 'Verify', status: 'pending' },
    ]);
    const active = checklist.locator('[data-step-status="inProgress"]');
    await expect(active).toHaveCount(1);
    await expect(active).toContainText('Implement state; Expand coverage');
    // During the gap, the last visible call stays in the one current slot,
    // even though the historical call was attributed to the completed step.
    await expect(active.locator('.live-work-preview')).toContainText('Viewed diff');
    await expect(checklist.locator('[data-step-status="completed"] .live-work-preview')).toHaveCount(0);
    fixture.codex.addProgressCommand('echo editing-native-history-fixture');
    await expect(active.locator('.live-work-preview')).toContainText('echo editing-native-history-fixture');
    await expect(active.locator('.progress-step-duration')).toBeVisible();
    if (process.env.CANVAS_TEST_PROGRESS_COLLAPSED_SCREENSHOT) await live.screenshot({path:process.env.CANVAS_TEST_PROGRESS_COLLAPSED_SCREENSHOT});
    await live.getByTitle('Show activity').click();
    await expect(checklist.locator('[data-step-status="completed"] .tool-block > summary').filter({hasText:'Viewed diff'})).toHaveCount(1);
    await expect(active.locator('.tool-block > summary').filter({hasText:'echo editing-native-history-fixture'})).toHaveCount(1);
    await expect(checklist.locator('.tool-block > summary').filter({hasText:'echo editing-native-history-fixture'})).toHaveCount(1);
    await expect(active).toHaveCount(1);
    if (process.env.CANVAS_TEST_PROGRESS_SCREENSHOT) await live.screenshot({path:process.env.CANVAS_TEST_PROGRESS_SCREENSHOT});
    fixture.releaseThoughts();
    await expect(live).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});

test('completed steps without in-progress intervals have frozen measured durations', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name:'Prompt', exact:true });
    await prompt.fill('long-progress-checklist');
    await prompt.press('Enter');
    const live = page.locator('.work-log[data-work-state="working"]');
    const checklist = live.getByRole('list',{name:'Progress checklist'});
    await expect(checklist).toBeVisible();
    const update = (a: 'pending' | 'completed', b: 'pending' | 'completed', c: 'pending' | 'inProgress') => fixture.codex.updateProgress([
      {step:'Keep architecture docs current',status:a},
      {step:'Implement mutation protocol',status:b},
      {step:'Complete persistent history',status:c},
      {step:'Verify results',status:'pending'},
    ]);
    update('pending','pending','pending');
    await expect(checklist.getByText('Implement mutation protocol')).toBeVisible();
    await page.waitForTimeout(1100);
    update('completed','pending','pending');
    await expect(checklist.locator('[data-step-status="completed"] .progress-step-duration')).toHaveText(/^[1-9]\ds$|^[1-9]s$|^\d+m /);
    await page.waitForTimeout(1100);
    update('completed','completed','inProgress');
    const completed = checklist.locator('[data-step-status="completed"] .progress-step-duration');
    await expect(completed).toHaveCount(2);
    const active = checklist.locator('[data-step-status="inProgress"]');
    fixture.codex.addProgressCommand('node --test tests/debug-native.test.mjs');
    await expect(active.locator('.live-work-preview')).toContainText('node --test');
    await expect(active.locator('.progress-step-duration')).toBeVisible();
    const frozen = await completed.allTextContents();
    await page.waitForTimeout(1150);
    expect(await completed.allTextContents()).toEqual(frozen);
    if (process.env.CANVAS_TEST_COMPLETED_TIMERS_SCREENSHOT) await live.screenshot({path:process.env.CANVAS_TEST_COMPLETED_TIMERS_SCREENSHOT});
    await live.getByTitle('Show activity').click();
    await expect(checklist.locator('[data-step-status="completed"] .progress-step-duration')).toHaveCount(2);
    expect(await completed.allTextContents()).toEqual(frozen);
  } finally { await app.close(); await fixture.close(); }
});

test('no native active step never produces a synthetic checklist item, including post-plan work', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name:'Prompt', exact:true });
    await prompt.fill('long-progress-checklist');
    await prompt.press('Enter');
    const live = page.locator('.work-log[data-work-state="working"]');
    const checklist = live.getByRole('list',{name:'Progress checklist'});
    await expect(checklist).toBeVisible();

    const update = (a: 'pending' | 'completed', b: 'pending' | 'inProgress' | 'completed') => fixture.codex.updateProgress([
      {step:'Collect evidence',status:a}, {step:'Verify evidence',status:b},
    ]);
    update('pending','pending');
    await expect(checklist.getByText('Collect evidence')).toBeVisible();
    await expect(checklist.locator('[data-step-status="inProgress"]')).toHaveCount(0);
    fixture.codex.addProgressCommand('echo before-active');
    await expect(live.locator('.live-work-preview')).toContainText('before-active');
    await expect(checklist.locator('.live-work-preview')).toHaveCount(0);
    await expect(live).not.toContainText('Unassigned activity');

    update('completed','inProgress');
    await expect(checklist.locator('[data-step-status="inProgress"]')).toContainText('Verify evidence');
    fixture.codex.addProgressCommand('echo active-step');
    await expect(checklist.locator('.live-work-preview')).toContainText('active-step');
    update('completed','completed');
    await expect(checklist.locator('[data-step-status="completed"]')).toHaveCount(2);
    await expect(checklist.locator('[data-step-status="inProgress"]')).toHaveCount(0);
    await page.waitForTimeout(20);
    fixture.codex.addProgressCommand('echo after-completion');
    await expect(live.locator('.live-work-preview')).toContainText('after-completion');
    await expect(checklist.locator('.live-work-preview')).toHaveCount(0);
    await expect(live).not.toContainText('Unassigned activity');
    await live.getByTitle('Show activity').click();
    const log = page.locator('.work-log').filter({ has: page.getByRole('list',{name:'Progress checklist'}) });
    const verify = async () => {
      for (const cmd of ['before-active','active-step','after-completion']) {
        await expect(log.locator('.tool-block > summary').filter({hasText:cmd})).toHaveCount(1);
      }
      await expect(log.locator('li .tool-block > summary').filter({hasText:'after-completion'})).toHaveCount(0);
      await expect(log.getByRole('list',{name:'Progress checklist'}).locator('[data-step-status="inProgress"]')).toHaveCount(0);
      await expect(log).not.toContainText('Unassigned activity');
      const ids = await log.locator('.tool-block[data-tool-id]').evaluateAll(rows => rows.map(row => row.getAttribute('data-tool-id')));
      expect(new Set(ids).size).toBe(ids.length);
    };
    await verify();
    fixture.releaseThoughts();
    await expect(live).toHaveCount(0);
    if (await log.count() === 0) await page.getByRole('button', {name: /^Worked/}).last().click();
    await verify();
  } finally { await app.close(); await fixture.close(); }
});

test('plan bullets disclose their own activity, Escape dismisses one level, and tail following survives', async ({ page }) => {
  const fixture = await createFixture();
  const chat = fixture.codex.seedHistory(fixture.cwd, 40);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.setViewportSize({ width: 1100, height: 650 });
    await page.goto(`${app.url}/#${app.token}`);
    await page.locator(`[data-session-path="${chat.id}"]`).click();
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('long-progress-checklist');
    await prompt.press('Enter');
    const pane = page.getByLabel('Conversation', { exact: true });
    const log = page.locator('.work-log[data-work-state="working"]');
    const checklist = log.getByRole('list', { name: 'Progress checklist' });
    await expect(checklist).toBeVisible();
    fixture.codex.addProgressCommand('first-step-command');
    await expect(checklist.locator('.live-work-preview')).toContainText('first-step-command');
    fixture.codex.updateProgress([
      { step: 'Review the diff', status: 'completed' },
      { step: 'Run tests', status: 'inProgress' },
    ]);
    for (let i = 0; i < 12; i++) fixture.codex.addProgressCommand(`test-command-${i}`);
    await expect(checklist.locator('.live-work-preview')).toContainText('test-command-11');
    const first = checklist.getByRole('button', { name: /Review the diff/ });
    const second = checklist.getByRole('button', { name: /Run tests/ });
    const header = log.locator('.work-log-toggle');
    const distance = () => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    const settle = async () => {
      await page.waitForFunction(() => !document.getAnimations().some(animation => animation.id === 'canvas-work-disclosure' && animation.playState === 'running'));
    };
    await expect.poll(distance).toBeLessThan(2);
    await first.click();
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await expect(second).toHaveAttribute('aria-expanded', 'false');
    await expect(header).toHaveAttribute('aria-expanded', 'false');
    await expect(first.locator('..').locator('.tool-block').filter({ hasText: 'first-step-command' })).toHaveCount(1);
    await settle();
    await expect.poll(distance).toBeLessThan(2);
    await second.click();
    await expect(second).toHaveAttribute('aria-expanded', 'true');
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await expect(second.locator('..').locator('.tool-block')).toHaveCount(12);
    await settle();
    await expect.poll(distance).toBeLessThan(2);
    await second.locator('..').locator('.tool-block > summary').last().click();
    const fullscreen = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(fullscreen).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(fullscreen).toBeHidden();
    await expect(second).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(distance).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await expect(second).toHaveAttribute('aria-expanded', 'false');
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await settle();
    await expect.poll(distance).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await expect(first).toHaveAttribute('aria-expanded', 'false');
    await settle();
    await expect.poll(distance).toBeLessThan(2);
    await header.click();
    await expect(header).toHaveAttribute('aria-expanded', 'true');
    await settle();
    await expect.poll(distance).toBeLessThan(2);
    // A reader who has deliberately moved away from the tail must stay there.
    await pane.evaluate(el => { el.scrollTop -= 350; });
    await expect.poll(distance).toBeGreaterThan(250);
    await second.click();
    await expect(second).toHaveAttribute('aria-expanded', 'false');
    await settle();
    // The collapse may clamp to the bottom when there is insufficient content
    // below the reader, but reopening must not start following the tail.
    await second.click();
    await expect(second).toHaveAttribute('aria-expanded', 'true');
    await settle();
    await expect.poll(distance).toBeGreaterThan(100);

    // Grouped tool disclosures inside a plan bullet use the same tail policy.
    for (const operation of ['lookup', 'fetch', 'verify']) fixture.codex.startProgressMcpTool('fixture', operation)();
    const cluster = second.locator('..').locator('details.tool-cluster');
    await expect(cluster).toHaveCount(1);
    await page.getByRole('button', { name: 'Jump to latest' }).click();
    await expect.poll(distance).toBeLessThan(2);
    await cluster.locator(':scope > summary').click();
    await expect(cluster).toHaveAttribute('open', '');
    await expect(cluster.locator('.tool-block > summary').last()).toBeVisible();
    await expect.poll(distance).toBeLessThan(2);
    await cluster.locator(':scope > summary').click();
    await expect(cluster).not.toHaveAttribute('open', '');
    await expect.poll(distance).toBeLessThan(2);
    expect(app.agent.view.transcript.busy).toBe(true);
    expect(fixture.requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(0);
    fixture.releaseThoughts();
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
