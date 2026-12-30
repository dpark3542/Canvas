import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('a cold existing chat paints before metadata-only resume and becomes usable without waiting for models', async ({ page }) => {
  const fixture = await createFixture();
  const request = fixture.codex.request.bind(fixture.codex);
  let target = '', releaseResume!: () => void, releaseModels!: () => void;
  const resume = new Promise<void>(resolve => { releaseResume = resolve; });
  const models = new Promise<void>(resolve => { releaseModels = resolve; });
  const warmed = new Set<string>();
  let modelPending = false, resumePending = false;
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    const { threadId, cursor, excludeTurns } = (params ?? {}) as { threadId: string; cursor?: string; excludeTurns?: boolean };
    if (method === 'model/list') { modelPending = true; await models; }
    if (method === 'thread/resume' && threadId === target) { expect(excludeTurns).toBe(true); resumePending = true; await resume; }
    if (method === 'thread/turns/list') {
      if (!cursor) warmed.add(threadId);
      return request<T>(method, params);
    }
    if (method === 'thread/queue/list' && threadId === target) {
      return { data: [{ id: 'one-queued', input: [{ type: 'text', text: 'Native queued input' }] }] } as T;
    }
    return request<T>(method, params);
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.sessions.list();
    const selected = fixture.codex.seedHistory(fixture.cwd, 65).id;
    const warmer = Array.from({ length: 12 }, () => fixture.codex.seedHistory(fixture.cwd, 1).id);
    target = selected;
    await app.metadata.update(value => ({ ...value, sessionOrder: [...warmer, target] }));
    await app.sessions.list();
    await expect.poll(() => warmed.size).toBe(12);
    expect(warmed.has(target)).toBe(false);

    await page.goto(`${app.url}/#${app.token}`);
    await page.locator(`[data-session-path="${target}"]`).click();
    await expect(page.getByText('History reply 64', { exact: true })).toBeVisible();
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'true');
    expect(warmed.has(target)).toBe(true);
    expect(resumePending).toBe(true);
    expect(app.agent.view.state).toBeNull();
    expect(app.metadata.get().lastSession).toBeUndefined();

    releaseResume();
    await expect(page.locator('main')).not.toHaveAttribute('aria-busy', 'true');
    await expect.poll(() => modelPending).toBe(true);
    await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeEditable();
    expect(app.agent.view.state?.sessionId).toBe(target);
    expect(app.agent.view.state?.messageCount).toBe(40);
    expect(app.agent.snapshot().history.before).toBeTruthy();
    expect(app.agent.snapshot().transcript.queued.followUp).toEqual([{ id: 'one-queued', text: 'Native queued input' }]);
    await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toHaveCount(0);
    releaseModels();
    await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toContainText('Fixture');
  } finally { releaseResume(); releaseModels(); await app.close(); await fixture.close(); }
});

test('a browser-warmed chat paints its first page before the open request reaches Canvas', async ({ page }) => {
  const fixture = await createFixture();
  const old = fixture.codex.seedHistory(fixture.cwd, 1);
  const target = fixture.codex.seedHistory(fixture.cwd, 66);
  const request = fixture.codex.request.bind(fixture.codex);
  let refresh: Promise<void> | undefined, releaseRefresh: (() => void) | undefined;
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/turns/list' && (params as { threadId?: string }).threadId === target.id) await refresh;
    return request<T>(method, params);
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  let release!: () => void;
  let hold = new Promise<void>(resolve => { release = resolve; });
  try {
    await app.agent.open({ path: old.path });
    await expect.poll(() => app.agent.browserPreviews().some(value => value.id === target.id)).toBe(true);
    await page.addInitScript(() => {
      const NativeEventSource = window.EventSource;
      window.EventSource = class extends NativeEventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          this.addEventListener('session-warm-cache', () => { document.documentElement.dataset.gotWarmChats = 'true'; });
          this.addEventListener('session-previews-invalidated', event => {
            document.documentElement.dataset.invalidatedChats = (event as MessageEvent).data;
          });
        }
      };
    });
    await page.route('**/api/open', async route => { await hold; await route.continue(); });
    await page.goto(`${app.url}/#${app.token}`);
    await expect(page.locator('html')).toHaveAttribute('data-got-warm-chats', 'true');
    await page.locator(`[data-session-path="${target.path}"]`).click();
    await expect(page.getByText('History reply 65', { exact: true })).toBeInViewport();
    await expect(page.getByText('History reply 0', { exact: true })).toHaveCount(0);
    await expect(page.locator('main')).toHaveAttribute('aria-busy', 'true');
    expect(app.agent.view.state?.sessionId).toBe(old.id);
    expect(fixture.requests.some(call => call.method === 'thread/resume' &&
      (call.params as { threadId: string }).threadId === target.id)).toBe(false);

    release();
    await expect(page.locator('main')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.getByText('History reply 65', { exact: true })).toBeInViewport();
    expect(app.agent.view.state?.sessionId).toBe(target.id);

    await page.locator(`[data-session-path="${old.path}"]`).click();
    await expect(page.getByText('History reply 0', { exact: true })).toBeInViewport();
    await expect(page.locator('main')).not.toHaveAttribute('aria-busy', 'true');
    refresh = new Promise<void>(resolve => { releaseRefresh = resolve; });
    fixture.codex.compact(target.id);
    await expect(page.locator('html')).toHaveAttribute('data-invalidated-chats', JSON.stringify([target.path]));
    hold = new Promise<void>(resolve => { release = resolve; });
    await page.locator(`[data-session-path="${target.path}"]`).click();
    await expect(page.getByText('History reply 65', { exact: true })).toHaveCount(0);
    await expect(page.getByText('History reply 0', { exact: true })).toBeInViewport();
    releaseRefresh?.();
    release();
    await expect(page.getByText('History reply 65', { exact: true })).toBeInViewport();
  } finally { releaseRefresh?.(); release(); await page.close(); await app.close(); await fixture.close(); }
});
