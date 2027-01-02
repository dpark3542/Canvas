import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { orderedSessions } from '../folders.ts';
import { createFixture } from './fixture.ts';

test('preloads only the first twelve chats per folder in bounded pages without opening or acknowledging them', async () => {
  const fixture = await createFixture();
  const codex = fixture.codex;
  const request = codex.request.bind(codex);
  const reads: { threadId: string; limit: number; sortDirection: string }[] = [];
  let inFlight = 0, concurrent = 0;
  codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method !== 'thread/turns/list') return request<T>(method, params);
    const page = params as typeof reads[number];
    reads.push(page);
    concurrent = Math.max(concurrent, ++inFlight);
    try {
      await new Promise(resolve => setTimeout(resolve, 25));
      return await request<T>(method, params);
    } finally { inFlight--; }
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex });
  try {
    await app.sessions.list();
    const left = Array.from({ length: 14 }, () => codex.seedHistory(fixture.cwd, 1).id);
    const right = Array.from({ length: 14 }, () => codex.seedHistory(fixture.cwd, 1).id);
    const archived = codex.seedHistory(fixture.cwd, 1).id;
    await app.metadata.update(metadata => ({
      ...metadata,
      groups: [...metadata.groups, { id: 'fixture-other', name: 'Other', collapsed: true }],
      sessionGroups: Object.fromEntries([...right, archived].map(path => [path, 'fixture-other'])),
      archivedSessions: [archived],
      sessionActivity: { [right[0]]: { completed: 10, read: 0 } },
    }));
    const ordered = orderedSessions(await app.sessions.list(), app.metadata.get().sessionOrder);
    const desired = [...ordered.filter(row => left.includes(row.path)).slice(0, 12), ...ordered.filter(row => right.includes(row.path)).slice(0, 12)];
    await expect.poll(() => reads.length).toBe(24);
    expect(reads.map(read => read.threadId).sort()).toEqual(desired.map(row => row.id).sort());
    expect(reads.every(read => read.limit === 20 && read.sortDirection === 'desc')).toBe(true);
    expect(concurrent).toBeLessThanOrEqual(2);
    expect(app.agent.view.state).toBeNull();
    expect(app.metadata.get().sessionActivity?.[right[0]]).toEqual({ completed: 10, read: 0 });
    expect(app.metadata.get().lastSession).toBeUndefined();
    expect(fixture.requests.some(call => call.method === 'thread/resume' || call.method === 'thread/start')).toBe(false);
  } finally { await app.close(); await fixture.close(); }
});

test('shows a warmed page before hydration finishes and discards it on failed activation', async ({ page }) => {
  const fixture = await createFixture();
  const codex = fixture.codex;
  const request = codex.request.bind(codex);
  const old = codex.seedHistory(fixture.cwd, 1);
  const target = codex.seedHistory(fixture.cwd, 65);
  const failTarget = codex.seedHistory(fixture.cwd, 70);
  const warmed = new Set<string>();
  let rejectNext = false;
  let release: (() => void) | undefined;
  codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    const { threadId } = (params ?? {}) as { threadId: string };
    if (method === 'thread/turns/list') {
      const result = await request<T>(method, params);
      warmed.add(threadId);
      return result;
    }
    if (method === 'thread/resume' && (threadId === target.id || threadId === failTarget.id)) {
      await new Promise<void>(resolve => { release = resolve; });
      if (rejectNext) throw new Error('Fixture could not hydrate this chat');
    }
    return request<T>(method, params);
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex });
  try {
    await app.agent.open({ path: old.id });
    await page.goto(`${app.url}/#${app.token}`);
    await expect(page.getByText('History reply 0', { exact: true })).toBeVisible();
    await expect.poll(() => warmed.has(target.id) && warmed.has(failTarget.id)).toBe(true);
    await page.locator(`[data-session-path="${target.id}"]`).click();
    await expect(page.getByText('History reply 64', { exact: true })).toBeVisible();
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'true');
    expect(app.agent.view.state?.sessionId).toBe(old.id);
    release?.();
    await expect(page.getByText('History reply 64', { exact: true })).toBeVisible();
    await expect(page.locator('main')).not.toHaveAttribute('aria-busy', 'true');
    expect(app.agent.view.state?.sessionId).toBe(target.id);
    expect(fixture.requests.filter(call => call.method === 'thread/resume' && (call.params as { threadId: string }).threadId === target.id)).toHaveLength(1);

    rejectNext = true;
    await page.locator(`[data-session-path="${failTarget.id}"]`).click();
    await expect(page.getByText('History reply 69', { exact: true })).toBeVisible();
    release?.();
    await expect(page.getByRole('alert')).toContainText('Fixture could not hydrate this chat');
    await expect(page.getByText('History reply 69', { exact: true })).toHaveCount(0);
    await expect(page.getByText('History reply 64', { exact: true })).toBeVisible();
    expect(app.agent.view.state?.sessionId).toBe(target.id);
  } finally { release?.(); await app.close(); await fixture.close(); }
});

test('the open chat fetches all older pages without mounting them before scrolling', async ({ page }) => {
  const fixture = await createFixture();
  const codex = fixture.codex;
  const old = codex.seedHistory(fixture.cwd, 1);
  const target = codex.seedHistory(fixture.cwd, 76);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex });
  try {
    await app.agent.open({ path: old.id });
    const requests = (method: string) => codex.requests.filter(call => call.method === method &&
      (call.params as { threadId?: string }).threadId === target.id);
    await expect.poll(() => requests('thread/turns/list').length).toBe(3);
    await page.goto(`${app.url}/#${app.token}`);
    await page.locator(`[data-session-path="${target.id}"]`).click();
    const transcript = page.getByLabel('Conversation', { exact: true });
    await expect(transcript.getByText('History reply 75', { exact: true })).toBeInViewport();
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeEditable();
    expect(requests('thread/resume').map(call => call.params)).toEqual([{ threadId: target.id, developerInstructions: expect.stringContaining('Session guidance.'), excludeTurns: true, config: { 'tools.update_plan.enabled': true, model_reasoning_summary: 'auto', 'features.concurrent_reasoning_summaries': false, 'features.step_model_switching': true } }]);
    // All 76 native turns are fetched, but only the recent page is rendered
    // until the reader actually scrolls back.
    await expect.poll(() => app.agent.view.transcript.messages.length).toBe(152);
    expect(requests('thread/turns/list')).toHaveLength(4);
    expect(requests('thread/turns/list').slice(1).every(call => !!(call.params as { cursor?: string }).cursor)).toBe(true);
    await expect(transcript.getByText('History reply 55', { exact: true })).toHaveCount(0);
    await expect(transcript.getByText('History reply 0', { exact: true })).toHaveCount(0);
    await expect(page.locator('main')).not.toHaveAttribute('aria-busy', 'true');
    await transcript.focus();
    await transcript.press('Home');
    await expect(transcript.getByText('History reply 55', { exact: true })).toHaveCount(1);
    await expect(transcript.getByText('History reply 56', { exact: true })).toHaveCount(1);
    await expect(transcript.getByText('History reply 0', { exact: true })).toHaveCount(0);
    await transcript.press('Home');
    await expect(transcript.getByText('History reply 35', { exact: true })).toHaveCount(1);
    await transcript.press('Home');
    await expect(transcript.getByText('History reply 0', { exact: true })).toHaveCount(1);
    expect(requests('thread/turns/list')).toHaveLength(4);

    await page.locator(`[data-session-path="${old.id}"]`).click();
    await page.locator(`[data-session-path="${target.id}"]`).click();
    await expect(transcript.getByText('History reply 75', { exact: true })).toBeInViewport();
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeEditable();
    await expect(transcript.getByText('History reply 55', { exact: true })).toHaveCount(0);
    expect(requests('thread/turns/list').filter(call => !(call.params as { cursor?: string }).cursor)).toHaveLength(1);
  } finally { await app.close(); await fixture.close(); }
});

test('switching chats cancels the browser history download', async ({ page }) => {
  const fixture = await createFixture();
  const long = fixture.codex.seedHistory(fixture.cwd, 90);
  const short = fixture.codex.seedHistory(fixture.cwd, 1);
  const request = fixture.codex.request.bind(fixture.codex);
  let release!: () => void, markStarted!: () => void;
  let olderReads = 0;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  const paused = new Promise<void>(resolve => { release = resolve; });
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    const { threadId, cursor } = (params ?? {}) as { threadId?: string; cursor?: string };
    if (method === 'thread/turns/list' && threadId === long.id && cursor) {
      olderReads++;
      markStarted();
      await paused;
    }
    return request<T>(method, params);
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ path: long.path });
    const canceled = page.waitForEvent('requestfailed', { predicate: request =>
      new URL(request.url()).pathname === '/api/history' && request.postDataJSON().sessionId === long.path });
    await page.goto(`${app.url}/#${app.token}`);
    await started;
    await page.locator(`[data-session-path="${short.path}"]`).click();
    await expect(page.getByText('History reply 0', { exact: true })).toBeInViewport();
    expect((await canceled).failure()).toBeTruthy();
    release();
    expect(olderReads).toBe(1);
    await expect(page.getByText('History reply 89', { exact: true })).toHaveCount(0);
  } finally { release(); await page.close(); await app.close(); await fixture.close(); }
});
