import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { orderedSessions } from '../folders.ts';
import { createFixture } from './fixture.ts';

test('preloads only the first five chats per folder in bounded pages without opening or acknowledging them', async () => {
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
    const left = Array.from({ length: 7 }, () => codex.seedHistory(fixture.cwd, 1).id);
    const right = Array.from({ length: 7 }, () => codex.seedHistory(fixture.cwd, 1).id);
    const archived = codex.seedHistory(fixture.cwd, 1).id;
    await app.metadata.update(metadata => ({
      ...metadata,
      groups: [...metadata.groups, { id: 'fixture-other', name: 'Other', collapsed: true }],
      sessionGroups: Object.fromEntries([...right, archived].map(path => [path, 'fixture-other'])),
      archivedSessions: [archived],
      sessionActivity: { [right[0]]: { completed: 10, read: 0 } },
    }));
    const ordered = orderedSessions(await app.sessions.list(), app.metadata.get().sessionOrder);
    const desired = [...ordered.filter(row => left.includes(row.path)).slice(0, 5), ...ordered.filter(row => right.includes(row.path)).slice(0, 5)];
    await expect.poll(() => reads.length).toBe(10);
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

test('warm switches reuse the first page and request older native turns only on scroll', async ({ page }) => {
  const fixture = await createFixture();
  const codex = fixture.codex;
  const old = codex.seedHistory(fixture.cwd, 1);
  const target = codex.seedHistory(fixture.cwd, 76);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex });
  try {
    await app.agent.open({ path: old.id });
    const requests = (method: string) => codex.requests.filter(call => call.method === method &&
      (call.params as { threadId?: string }).threadId === target.id);
    await expect.poll(() => requests('thread/turns/list').length).toBe(1);
    await page.goto(`${app.url}/#${app.token}`);
    await page.locator(`[data-session-path="${target.id}"]`).click();
    const transcript = page.getByLabel('Conversation', { exact: true });
    await expect(transcript.getByText('History reply 75', { exact: true })).toBeInViewport();
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeEditable();
    expect(requests('thread/resume').map(call => call.params)).toEqual([{ threadId: target.id, excludeTurns: true, config: { 'tools.update_plan.enabled': true } }]);
    expect(requests('thread/turns/list')).toHaveLength(1);
    expect(app.agent.view.transcript.messages).toHaveLength(40);
    await expect(transcript.getByText('History reply 55', { exact: true })).toHaveCount(0);
    await transcript.hover();
    await page.mouse.wheel(0, -10000);
    await expect(transcript.getByText('History reply 55', { exact: true })).toHaveCount(1);
    await expect(transcript.getByText('History reply 56', { exact: true })).toHaveCount(1);
    await expect(transcript.getByText('History reply 0', { exact: true })).toHaveCount(0);
    expect(requests('thread/turns/list')).toHaveLength(2);
    expect(requests('thread/turns/list')[1].params).toEqual(expect.objectContaining({ limit: 20, cursor: expect.any(String) }));

    await page.locator(`[data-session-path="${old.id}"]`).click();
    await page.locator(`[data-session-path="${target.id}"]`).click();
    await expect(transcript.getByText('History reply 75', { exact: true })).toBeInViewport();
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeEditable();
    await expect(transcript.getByText('History reply 55', { exact: true })).toHaveCount(0);
    expect(requests('thread/turns/list')).toHaveLength(2);
  } finally { await app.close(); await fixture.close(); }
});
