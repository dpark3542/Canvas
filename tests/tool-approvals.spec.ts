import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { approvalTransportFixture } from './codex-approval-fixture.ts';

test('displays a scoped native approval and denies unresolved prompts when the last tab closes', async ({ page }) => {
  const fixture = await createFixture();
  const { rpc, transport, sent } = approvalTransportFixture();
  Object.assign(fixture.codex, {
    onApprovals: rpc.onApprovals.bind(rpc), getApprovals: rpc.getApprovals.bind(rpc),
    answerApproval: rpc.answerApproval.bind(rpc), denyApprovals: rpc.denyApprovals.bind(rpc),
  });
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex, dev: true });
  let closed = false;
  try {
    const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
    await page.goto(`${app.url}/#${app.token}`);
    await expect(page.getByRole('button', { name: 'New chat', exact: true })).toBeEnabled();
    const inject = (id: string, availableDecisions: string[]) => transport.handle({
      id, method: 'item/commandExecution/requestApproval',
      params: { threadId: state.sessionId, turnId: 'live-turn', itemId: 'shell', command: 'printf test', reason: 'Synthetic approval test', availableDecisions },
    });
    inject('one', ['accept', 'decline']);
    const card = page.getByRole('region', { name: 'Run this command?' });
    await expect(card.getByText('printf test', { exact: true })).toBeVisible();
    await expect(card.getByText(/Synthetic approval test/)).toBeVisible();
    assertNone();
    const id = rpc.getApprovals(state.sessionId)[0].id;
    const wrong = await page.evaluate(id => fetch('/api/approval', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' }, body: JSON.stringify({ threadId: 'wrong', id, decision: 'allow' }) }).then(response => response.status), id);
    expect(wrong).toBe(409);
    assertNone();
    await card.getByRole('button', { name: 'Allow once' }).click();
    await expect(card).toHaveCount(0);
    expect(sent).toEqual([{ id: 'one', result: { decision: 'accept' } }]);
    transport.handle({ id: 'file', method: 'item/fileChange/requestApproval', params: { threadId: state.sessionId, turnId: 'live-turn', itemId: 'file-item' } });
    const file = page.getByRole('region', { name: 'Allow these file changes?' });
    await expect(file.getByText(/hasn’t supplied a file list/)).toBeVisible();
    const fake = fixture.codex as unknown as { emit(method: string, params: Record<string, unknown>): void };
    fake.emit('item/started', { threadId: state.sessionId, turnId: 'live-turn', item: { id: 'file-item', type: 'fileChange', status: 'inProgress', changes: [{ path: 'hello.txt', kind: { type: 'update' }, diff: '+test' }] } });
    await file.getByText('hello.txt', { exact: true }).click();
    await expect(file.getByLabel('Proposed changes to hello.txt')).toHaveText('+test');
    await file.getByRole('button', { name: 'Deny' }).click();
    await expect(file).toHaveCount(0);
    inject('two', ['acceptForSession', 'decline']);
    await expect(card).toBeVisible();
    await expect(card.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
    await page.close();
    await expect.poll(() => sent).toEqual([
      { id: 'one', result: { decision: 'accept' } },
      { id: 'file', result: { decision: 'decline' } },
      { id: 'two', result: { decision: 'decline' } },
    ]);
    const next = await page.context().newPage();
    await next.goto(`${app.url}/#${app.token}`);
    await expect(next.getByRole('button', { name: 'New chat', exact: true })).toBeEnabled();
    inject('shutdown', ['accept', 'decline']);
    await expect(next.getByRole('region', { name: 'Run this command?' })).toBeVisible();
    await app.close();
    closed = true;
    expect(sent.at(-1)).toEqual({ id: 'shutdown', result: { decision: 'decline' } });
    await next.close();
    function assertNone() { expect(sent).toHaveLength(0); }
  } finally {
    if (!page.isClosed()) await page.close();
    if (!closed) await app.close();
    await fixture.close();
  }
});
