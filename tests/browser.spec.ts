import { test, expect, type Page } from '@playwright/test';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory, seedReasoningLayout } from './fixture.ts';
import { HISTORY_PAGE_SIZE } from '../server/history.ts';

let fixture: Awaited<ReturnType<typeof createFixture>>;
let app: Awaited<ReturnType<typeof createCanvasServer>>;
let previous: string | undefined;
test.beforeAll(async () => {
  fixture = await createFixture();
  previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), customTools: fixture.customTools });
});
test.afterAll(async () => {
  await app?.close(); await fixture?.close();
  if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previous;
});
async function connect(page: Page) {
  await page.goto(`${app.url}/#${app.token}`);
  await expect(page.getByRole('button', { name: 'New chat', exact: true })).toBeEnabled();
}
async function createChat(page: Page, cwd: string) {
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('textbox', { name: 'Working directory' }).fill(cwd);
  await page.getByRole('button', { name: 'Create chat' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled();
}
async function prompt(page: Page, message: string) {
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(message);
  await page.getByRole('button', { name: 'Send prompt' }).click();
}

test('Codex-like UI: direct SDK stream, rendering, folders, reconnect and interrupt', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await connect(page);
  await createChat(page, fixture.cwd);
  await prompt(page, 'rich use-tool');
  await expect(page.getByRole('button', { name: 'Interrupt generation' })).toBeVisible();
  await expect(page.locator('.assistant h2')).toHaveText('A small, native interface');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(page.locator('.katex-display')).toHaveCount(2);
  await expect(page.locator('.katex')).toHaveCount(4);
  await expect(page.locator('[data-streamdown="mermaid"] svg')).toBeVisible();
  await expect(page.locator('[data-streamdown="code-block-body"]')).toContainText('const canvas');
  const colors = await page.locator('[data-streamdown="code-block-body"] span[style]').evaluateAll(nodes => [...new Set(nodes.map(node => getComputedStyle(node).color))]);
  expect(colors.length).toBeGreaterThan(1);
  expect(await page.evaluate(() => (window as unknown as { canvasInjected?: boolean }).canvasInjected)).toBeUndefined();
  await expect(page.locator('.reasoning-item > .markdown')).toHaveCount(0);
  await expect(page.locator('.tool-body')).toHaveCount(0);
  await page.locator('.work-log-toggle').first().click();
  const reasoning = page.locator('.reasoning-item').first();
  await expect(reasoning).toContainText('Checking the local session.');
  await expect(reasoning.locator('svg')).toHaveCount(1);
  await expect(reasoning.locator('summary')).toHaveCount(0);
  await page.locator('.tool-block > summary').filter({ hasText: 'Read' }).first().click();
  await expect(page.getByText('native-tool-result', { exact: false }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Rename current session' }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Proof of concept');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.session-row').filter({ hasText: 'Proof of concept' })).toBeVisible();
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  await page.getByRole('textbox', { name: 'Folder name' }).fill('Personal');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const folder = page.getByRole('region', { name: 'Folder Personal', exact: true });
  const folderToggle = page.getByRole('button', { name: 'Personal', exact: true });
  const currentId = app.agent.view.state!.sessionId;
  await page.locator('.session-row').filter({ hasText: 'Proof of concept' }).dragTo(folder);
  await expect(folder.locator('.session-row')).toContainText('Proof of concept');
  const folderName = (await folder.locator('.folder-toggle > span').boundingBox())!;
  const nestedTitle = (await folder.locator('.session-title').boundingBox())!;
  expect(Math.abs(folderName.x - nestedTitle.x)).toBeLessThan(4);
  expect(app.agent.view.state!.sessionId).toBe(currentId);
  await page.getByLabel('Options for Proof of concept', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rename', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: /Folder for Proof/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await folderToggle.click();
  await page.reload();
  await expect(folderToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.session-row').filter({ hasText: 'Proof of concept' })).toHaveCount(0);
  await folderToggle.click();
  await expect(page.locator('[data-streamdown="mermaid"] svg')).toBeVisible();
  await expect.poll(() => page.locator('[data-streamdown="code-block-body"] span[style]').evaluateAll(nodes => new Set(nodes.map(node => getComputedStyle(node).color)).size)).toBeGreaterThan(1);
  await page.screenshot({ path: '.reference/canvas-conversation.png', fullPage: true });

  const usage = page.getByRole('status', { name: 'Usage', exact: true });
  await expect(usage).toContainText('Subscription usage is available for Codex sessions.');
  await expect(page.locator('.sidebar-footer')).not.toContainText(/Next reset|Weekly reset|Reset credits|Updated|Local · Pi/);
  await expect(page.locator('.composer-area')).not.toContainText('Subscription usage');
  await expect(page.locator('[data-streamdown="mermaid"] svg')).toBeVisible();
  await page.reload();
  await expect(usage).toContainText('Subscription usage is available for Codex sessions.');
  await page.getByLabel('Options for folder Personal', { exact: true }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Personal', exact: true })).toHaveCount(0);
  await expect(page.locator('.session-row').filter({ hasText: 'Proof of concept' })).toBeVisible();

  await createChat(page, fixture.otherCwd);
  await prompt(page, 'hello');
  await expect(page.locator('.assistant .markdown').last()).toContainText('Canvas ready.');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await page.locator('.session-row').filter({ hasText: 'Proof of concept' }).click();
  await expect(page.locator('.session-header strong')).toHaveText('Proof of concept');
  await expect(page.locator('.assistant .markdown').first()).toContainText('A small, native interface');
  await prompt(page, 'slow');
  await expect(page.locator('.assistant .markdown').last()).toContainText('streaming');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Interrupt generation' })).toBeVisible();
  await expect(page.locator('.assistant .markdown').last()).toContainText('streaming');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  expect(app.agent.view.transcript.busy).toBe(false);
  expect(errors).toEqual([]);
});

test('activity shows only the latest live step, then keeps details behind one folded log', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await connect(page);
  await createChat(page, fixture.cwd);
  await prompt(page, 'activity-tools');
  const live = page.locator('.live-tool').filter({ has: page.locator('.command-hint') });
  await expect(live).toHaveAttribute('data-tool-state', 'running');
  await expect(live).toContainText('Running');
  await expect(live.locator('.activity-shimmer')).toHaveCount(1);
  const group = page.locator('.work-log-toggle');
  await expect(group).toHaveText(/Working for/);
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  const preview = page.locator('.live-work-preview');
  await expect(preview).toHaveCount(1);
  const previewHeight = (await preview.boundingBox())!.height;
  await page.waitForTimeout(1100);
  expect((await preview.boundingBox())!.height).toBe(previewHeight);
  await expect(page.locator('.tool-block:visible')).toHaveCount(0);
  // Live activity has a stable, compact footprint, but it can still be opened
  // before the run settles to inspect every action including the latest one.
  await group.click();
  await expect(page.locator('.tool-block')).toHaveCount(4);
  await group.click();
  await fixture.releaseTools();
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(group).toHaveText(/Worked for/);
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  await expect(group).not.toContainText(/step|failed/);
  const groupTop = (await group.boundingBox())!.y;
  await group.click();
  const command = page.locator('.tool-block').filter({ has: page.locator('.command-hint') });
  const calls = page.locator('.tool-block').filter({ has: page.locator('.tool-hint:not(.command-hint)') });
  await expect(calls).toHaveCount(3);
  await expect(calls.nth(0).locator('.tool-hint')).toHaveText('hello.txt');
  await expect(calls.nth(1).locator('.tool-hint')).toHaveText('guide.md');
  await expect(calls.nth(2)).toHaveAttribute('data-tool-state', 'error');
  await expect(calls.nth(2).locator('.tool-label')).toHaveText('Read failed');
  expect(Math.abs((await group.boundingBox())!.y - groupTop)).toBeLessThan(2);
  await command.locator(':scope > summary').click();
  await expect(command.locator('.tool-arguments')).toContainText('fixture activity command');
  await expect(command.locator('.tool-output')).toContainText('checks passed');
  const [workFont, commandFont] = await Promise.all([
    group.evaluate(node => ({ family: getComputedStyle(node).fontFamily, size: getComputedStyle(node).fontSize })),
    command.locator('.command-hint').evaluate(node => ({ family: getComputedStyle(node).fontFamily, size: getComputedStyle(node).fontSize })),
  ]);
  expect(commandFont).toEqual(workFont);
  await expect(page.locator('.tool-preview')).toHaveCount(0);
  await group.click();
  await expect(page.locator('.tool-body')).toHaveCount(0);
  await expect(page.locator('.reasoning-item > .markdown')).toHaveCount(0);
  await page.screenshot({ path: '.reference/canvas-tool-activity.png', fullPage: true, animations: 'disabled' });
  expect(errors).toEqual([]);
});

test('every activity line has an icon and an even work-log rhythm', async ({ page }) => {
  const layout = seedReasoningLayout(fixture.cwd);
  await connect(page);
  await page.locator(`.session-row[data-session-path=${JSON.stringify(layout.path)}]`).click();
  await page.locator('.work-log-toggle').click();

  const reasoning = page.locator('.reasoning-item');
  await expect(reasoning).toHaveCount(8);
  await expect(reasoning.locator('svg')).toHaveCount(8);
  await expect(reasoning.locator('.markdown p')).toHaveCount(8);
  expect(await reasoning.evaluateAll(nodes => nodes.every(node => node.querySelectorAll('svg').length === 1 && node.querySelectorAll('.markdown p').length === 1))).toBe(true);

  const rows = page.locator('.work-log-details > .activity-item');
  await expect(rows).toHaveCount(9);
  const tops = await rows.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
  for (let index = 1; index < tops.length; index++) expect(tops[index] - tops[index - 1]).toBeCloseTo(38.4, 0);
  await page.locator('.work-log').screenshot({ path: '.reference/canvas-reasoning-layout.png', animations: 'disabled' });
});

test('interleaved Worked batches remain ordered around assistant prose', async ({ page }) => {
  await connect(page);
  await createChat(page, fixture.cwd);
  await prompt(page, 'interleaved-actions');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  const ordered = page.locator('.message.assistant .work-log-toggle, .message.assistant .answer-block');
  await expect(ordered).toHaveCount(4);
  await expect(ordered.nth(0)).toHaveText(/Worked/);
  await expect(ordered.nth(1)).toHaveText('Text A stays between the two action batches.');
  await expect(ordered.nth(2)).toHaveText(/Worked/);
  await expect(ordered.nth(3)).toHaveText('Text B follows the second action batch.');
  const work = page.locator('.message.assistant .work-log');
  await expect(work).toHaveCount(2);
  await work.nth(0).locator('.work-log-toggle').click();
  await expect(work.nth(0).locator('.tool-hint')).toHaveText('hello.txt');
  await work.nth(1).locator('.work-log-toggle').click();
  await expect(work.nth(1).locator('.tool-hint')).toHaveText('guide.md');
});

test('nested parallel calls stay correlated and disclose independently across reconnect', async ({ page }) => {
  await connect(page);
  await createChat(page, fixture.cwd);
  await prompt(page, 'nested-tools');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  const parent = page.locator('.tool-block').filter({ has: page.locator('.tool-hint', { hasText: 'fixture_nested' }) });
  await page.locator('.work-log-toggle').click();
  await expect(parent.locator(':scope > summary')).toContainText('2 sub-tools');
  await expect(page.locator('.nested-tools')).toHaveCount(0);
  await parent.locator(':scope > summary').focus();
  await page.keyboard.press('Enter');
  const children = parent.locator('.nested-tools .tool-block');
  await expect(children).toHaveCount(2);
  await expect(children.nth(0)).toHaveAttribute('data-tool-state', 'complete');
  await expect(children.nth(1)).toHaveAttribute('data-tool-state', 'error');
  await children.first().locator(':scope > summary').click();
  await expect(children.first().locator('.tool-output')).toContainText('native-tool-result');
  await expect(children.last().locator('.tool-body')).toHaveCount(0);
  const ids = await children.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-tool-id')));
  expect(ids[0]).not.toBe(ids[1]);
  await page.reload();
  await page.locator('.work-log-toggle').click();
  await expect(parent.locator(':scope > summary')).toContainText('2 sub-tools');
  await expect(page.locator('.tool-body')).toHaveCount(0);
  await parent.locator(':scope > summary').click();
  await expect(children).toHaveCount(2);
  expect(await children.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-tool-id')))).toEqual(ids);
});

test('motion has a static reduced-motion fallback and stops with a native interrupted tool', async ({ page }) => {
  await connect(page);
  await createChat(page, fixture.cwd);
  await expect(page.locator('.app')).toHaveCSS('transition-duration', '0.18s');
  const sidebar = page.locator('.sidebar');
  await sidebar.evaluate(node => { (window as unknown as { retainedSidebar: Element }).retainedSidebar = node; });
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(sidebar).toBeHidden();
  await expect.poll(() => page.locator('.app').evaluate(node => getComputedStyle(node).gridTemplateColumns.startsWith('0px '))).toBe(true);
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(sidebar).toBeVisible();
  expect(await sidebar.evaluate(node => node === (window as unknown as { retainedSidebar: Element }).retainedSidebar)).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.app')).toHaveCSS('transition-duration', '0s');
  await prompt(page, 'activity-abort');
  const command = page.locator('.live-tool').filter({ has: page.locator('.command-hint') });
  await expect(command).toHaveAttribute('data-tool-state', 'running');
  const label = command.locator('.activity-shimmer');
  await expect(label).toHaveCSS('animation-name', 'none');
  await expect(label).toHaveCSS('background-image', 'none');
  expect(await label.evaluate(node => getComputedStyle(node).color)).not.toBe('rgba(0, 0, 0, 0)');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(sidebar).toBeHidden();
  expect(app.agent.view.transcript.busy).toBe(true);
  await page.getByRole('button', { name: 'Interrupt generation' }).click();
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(command).toHaveCount(0);
  await expect(page.locator('.activity-shimmer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect.poll(() => app.metadata.get().sidebarCollapsed).toBe(false);
});

test('an unfinished historical call does not start running again with a newer turn', async ({ page }) => {
  const manager = SessionManager.create(fixture.cwd);
  const timestamp = Date.now() - 1000;
  manager.appendMessage({ role: 'user', content: 'An earlier interrupted task', timestamp });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'toolCall', id: 'unfinished-native-call', name: 'bash', arguments: { command: 'echo unfinished' } }],
    timestamp: timestamp + 1, api: 'openai-completions', provider: 'canvas-test', model: 'fixture', stopReason: 'toolUse',
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
  manager.appendSessionInfo('Unfinished native tool');
  await connect(page);
  await page.locator(`.session-row[data-session-path=${JSON.stringify(manager.getSessionFile())}]`).click();
  await page.locator('.work-log-toggle').first().click();
  const old = page.locator('.tool-block[data-tool-id="unfinished-native-call"]');
  await expect(old).toHaveAttribute('data-tool-state', 'incomplete');
  await prompt(page, 'slow');
  await expect(page.locator('.assistant .markdown').last()).toContainText('streaming');
  await expect(old).toHaveAttribute('data-tool-state', 'incomplete');
  await expect(old.locator('.activity-shimmer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Interrupt generation' }).click();
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
});

test('new chats center the composer; model controls and title actions follow the Codex layout', async ({ page }) => {
  await connect(page);
  await createChat(page, fixture.cwd);
  await expect(page.locator('.composer .activity, .composer .activity-shimmer, .composer-hint')).toHaveCount(0);
  const heading = (await page.getByRole('heading', { name: 'What will you build?' }).boundingBox())!;
  const composer = (await page.locator('.composer').boundingBox())!;
  const model = (await page.getByRole('combobox', { name: 'Model', exact: true }).boundingBox())!;
  const title = (await page.locator('.session-header strong').boundingBox())!;
  const more = (await page.getByRole('button', { name: 'Rename current session' }).boundingBox())!;
  expect(composer.y - heading.y - heading.height).toBeLessThan(100);
  expect(composer.y).toBeGreaterThan(heading.y + heading.height);
  expect(composer.y + composer.height).toBeLessThan(900 * .8);
  expect(model.x).toBeGreaterThan(composer.x + composer.width * .65);
  expect(more.x - title.x - title.width).toBeLessThan(20);
  const add = (await page.getByRole('button', { name: 'Attach images', exact: true }).boundingBox())!;
  expect(add.x).toBeLessThan(composer.x + 56);
  await expect(page.getByRole('combobox', { name: 'Pi commands', exact: true })).toHaveCount(0);
  await expect(page.locator('.composer input[type="file"]')).toHaveCount(1);
  await page.screenshot({ path: '.reference/canvas-new-chat.png', fullPage: true });
});

test('only bounded panes scroll; the conversation uses the available width', async ({ page }) => {
  await connect(page);
  await createChat(page, fixture.cwd);
  await prompt(page, 'rich');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(page.locator('[data-streamdown="mermaid"] svg')).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 680 });
  const conversation = page.locator('.conversation');
  await expect.poll(() => conversation.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  const main = (await page.locator('main').boundingBox())!;
  const inner = (await page.locator('.conversation-inner').boundingBox())!;
  const header = (await page.locator('.session-header').boundingBox())!;
  const composer = (await page.locator('.composer-area').boundingBox())!;
  expect(inner.x - main.x).toBeLessThanOrEqual(24);
  expect(main.x + main.width - inner.x - inner.width).toBeLessThanOrEqual(24);
  expect(inner.width / main.width).toBeGreaterThan(.95);
  expect(composer.width / main.width).toBeGreaterThan(.95);
  await conversation.evaluate(node => { node.scrollTop = 0; });
  const bounds = (await conversation.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 350);
  await expect.poll(() => conversation.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await conversation.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.mouse.wheel(0, 2000);
  await conversation.evaluate(node => { node.scrollTop = 0; });
  await page.mouse.wheel(0, -2000);
  await page.mouse.move(header.x + 40, header.y + 20);
  await page.mouse.wheel(0, 1200);
  await page.evaluate(() => window.scrollTo(0, 1000));
  expect(await page.evaluate(() => ({ top: window.scrollY, height: document.documentElement.scrollHeight, viewport: innerHeight }))).toEqual({ top: 0, height: 680, viewport: 680 });
  expect((await page.locator('.session-header').boundingBox())!.y).toBe(header.y);
  expect((await page.locator('.composer-area').boundingBox())!.y).toBe(composer.y);
  const usage = (await page.getByRole('status', { name: 'Usage', exact: true }).boundingBox())!;
  expect(usage.y + usage.height).toBeLessThanOrEqual(680);
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A long draft\\n'.repeat(70));
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const input = (await page.getByRole('textbox', { name: 'Prompt', exact: true }).boundingBox())!;
  expect(input.y + input.height).toBeLessThanOrEqual(680);
});

test('a short recent chunk does not fetch an oversized earlier message without an upward gesture', async ({ page }) => {
  const manager = SessionManager.create(fixture.cwd);
  manager.appendMessage({ role: 'user', content: 'Earlier text. '.repeat(24_000), timestamp: Date.now() });
  manager.appendMessage({ role: 'custom', customType: 'recent', display: true, content: 'Most recent reply.', timestamp: Date.now() + 1 });
  manager.appendSessionInfo('Budgeted native history');
  let requests = 0;
  page.on('request', request => { if (request.url().endsWith('/api/history')) requests++; });
  await connect(page);
  const row = page.locator(`.session-row[data-session-path=${JSON.stringify(manager.getSessionFile())}]`);
  await row.click();
  await expect(row).toHaveAttribute('aria-current', 'page');
  const messages = page.locator('.conversation [data-message]');
  await expect(messages).toHaveCount(1);
  await expect(page.getByText('Most recent reply.', { exact: true })).toBeVisible();
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  expect(requests).toBe(0);
  const conversation = page.locator('.conversation');
  expect(await conversation.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
  const bounds = (await conversation.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, -300);
  await expect(messages).toHaveCount(2);
  expect(requests).toBe(1);
});

test('one upward gesture prepends one history page without a top-loading loop', async ({ page }) => {
  const long = seedHistory(fixture.cwd);
  let requests = 0, release!: () => void, received!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const seen = new Promise<void>(done => { received = done; });
  await page.route('**/api/history', async route => { requests++; received(); await gate; await route.continue(); });
  await connect(page);
  await page.locator(`.session-row[data-session-path=${JSON.stringify(long.path)}]`).click();
  const conversation = page.locator('.conversation');
  const messages = page.locator('.conversation [data-message]');
  await expect(messages).toHaveCount(HISTORY_PAGE_SIZE);
  await messages.first().evaluate(node => { (window as unknown as { retainedHistoryMessage: Element }).retainedHistoryMessage = node; });
  await conversation.evaluate(node => { node.scrollTop = 1; });
  await seen;
  const before = await page.evaluate(() => (window as unknown as { retainedHistoryMessage: Element }).retainedHistoryMessage.getBoundingClientRect().y);
  release();
  await expect(messages).toHaveCount(HISTORY_PAGE_SIZE * 2);
  expect(Math.abs(await page.evaluate(() => (window as unknown as { retainedHistoryMessage: Element }).retainedHistoryMessage.getBoundingClientRect().y) - before)).toBeLessThan(2);
  await page.waitForTimeout(300);
  expect(requests).toBe(1);
  await expect(messages).toHaveCount(HISTORY_PAGE_SIZE * 2);
});

test('recent history first; prepending preserves viewport, selection, disclosures and live streaming', async ({ page }) => {
  const long = seedHistory(fixture.cwd);
  const requests: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  await page.route('**/api/history', async route => {
    requests.push(route.request().postDataJSON().before);
    if (requests.length === 1) await gate;
    await route.continue();
  });
  await connect(page);
  const row = page.locator(`.session-row[data-session-path=${JSON.stringify(long.path)}]`);
  await row.click();
  await expect(row).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'History reply 79', exact: true })).toBeVisible();
  const messages = page.locator('.conversation [data-message]');
  const conversation = page.locator('.conversation');
  await expect(messages).toHaveCount(HISTORY_PAGE_SIZE);
  await expect.poll(() => conversation.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);
  expect(requests.length).toBe(0);
  await expect(page.getByText('History prompt 0', { exact: true })).toHaveCount(0);
  await expect(page.locator('.reasoning-item > .markdown')).toHaveCount(0);
  const exploration = page.locator('.work-log-toggle').last();
  await exploration.click();
  const disclosure = page.locator('.tool-block').last();
  await disclosure.locator(':scope > summary').click();
  await expect(disclosure.locator('.tool-output')).toHaveText('History tool output 79');

  await conversation.evaluate(node => { node.scrollTop = 80; });
  await expect.poll(() => requests.length).toBe(1);
  const retained = await messages.first().evaluate(node => {
    (window as unknown as { retainedMessage: Element }).retainedMessage = node;
    const text = node.querySelector('p')!.firstChild!;
    window.getSelection()!.setBaseAndExtent(text, 0, text, 11);
    return { y: node.getBoundingClientRect().top, selected: window.getSelection()!.toString() };
  });
  release();
  await expect(messages).toHaveCount(HISTORY_PAGE_SIZE * 2);
  // Streamdown defers off-screen diagrams. Simulate their later intrinsic-size change.
  await page.locator('[data-streamdown="mermaid-block"]').evaluate(node => { (node as HTMLElement).style.minHeight = '320px'; });
  await expect.poll(() => page.evaluate(y => {
    const node = (window as unknown as { retainedMessage: Element }).retainedMessage;
    return node.isConnected ? Math.abs(node.getBoundingClientRect().top - y) : Infinity;
  }, retained.y)).toBeLessThan(2);
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe(retained.selected);
  await expect(disclosure).toHaveAttribute('open', '');
  await expect(exploration).toHaveAttribute('aria-expanded', 'true');
  expect(requests.length).toBe(1);
  await page.keyboard.press('Alt+Shift+ArrowUp');
  expect(await page.evaluate(() => window.getSelection()!.toString())).toContain('Saved reply number 66.');
  await page.keyboard.press('Alt+Shift+ArrowDown');
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe(retained.selected);

  await prompt(page, 'slow');
  await expect(page.locator('.assistant .markdown').last()).toContainText('streaming');
  await conversation.evaluate(node => { node.scrollTop = 1; node.dispatchEvent(new Event('scroll', { bubbles: true })); });
  await expect(messages).toHaveCount(HISTORY_PAGE_SIZE * 3 + 2);
  expect(app.agent.view.transcript.busy).toBe(true);
  const active = app.agent.view.state!.sessionId;
  await page.reload();
  await expect(page.getByRole('button', { name: 'Interrupt generation' })).toBeVisible();
  await expect(page.locator('.assistant .markdown').last()).toContainText('streaming');
  await expect(messages).toHaveCount(HISTORY_PAGE_SIZE);
  expect(app.agent.view.state!.sessionId).toBe(active);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();

  const total = long.count + 2;
  for (let loaded = HISTORY_PAGE_SIZE; loaded < total; loaded = Math.min(loaded + HISTORY_PAGE_SIZE, total)) {
    await conversation.evaluate(node => { node.scrollTop = 1; });
    await expect(messages).toHaveCount(Math.min(loaded + HISTORY_PAGE_SIZE, total));
  }
  await expect(page.getByRole('button', { name: 'Load earlier messages', exact: true })).toHaveCount(0);
  const startMarker = page.locator('.history-loader[role="separator"]');
  await expect(startMarker).toBeVisible();
  const markerBox = (await startMarker.boundingBox())!, innerBox = (await page.locator('.conversation-inner').boundingBox())!;
  expect(Math.abs(markerBox.x + markerBox.width / 2 - (innerBox.x + innerBox.width / 2))).toBeLessThan(1);
  expect(await page.locator('.conversation .message.user').allTextContents()).toEqual([
    ...Array.from({ length: 80 }, (_, i) => `History prompt ${i}`), 'slow',
  ]);
});

test('history failures can be retried; a late page cannot leak into a newly selected session', async ({ page }) => {
  const long = seedHistory(fixture.otherCwd);
  let attempts = 0, release!: () => void, received!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const captured = new Promise<void>(done => { received = done; });
  await page.route('**/api/history', async route => {
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 503, json: { error: 'History temporarily unavailable' } });
    if (attempts === 3) {
      const response = await route.fetch();
      received(); await gate;
      return route.fulfill({ response });
    }
    await route.continue();
  });
  await connect(page);
  const row = page.locator(`.session-row[data-session-path=${JSON.stringify(long.path)}]`);
  await row.click();
  await expect(row).toHaveAttribute('aria-current', 'page');
  const messages = page.locator('.conversation [data-message]');
  await expect(messages).toHaveCount(HISTORY_PAGE_SIZE);
  await page.locator('.conversation').evaluate(node => { node.scrollTop = 80; });
  await expect(page.getByRole('alert')).toHaveText('History temporarily unavailable');
  expect(attempts).toBe(1);
  await page.getByRole('button', { name: 'Retry loading earlier messages' }).click();
  await expect(messages).toHaveCount(HISTORY_PAGE_SIZE * 2);
  expect(attempts).toBe(2);
  await page.locator('.conversation').evaluate(node => { node.scrollTop = 80; });
  await captured;
  await createChat(page, fixture.cwd);
  await expect(page.getByRole('heading', { name: 'What will you build?' })).toBeVisible();
  const active = app.agent.view.state!.sessionId;
  const late = page.waitForResponse(response => response.url().endsWith('/api/history'));
  release(); await (await late).finished();
  await expect(messages).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'What will you build?' })).toBeVisible();
  expect(app.agent.view.state!.sessionId).toBe(active);
});

test('folder drops do not interrupt generation and reject unknown session paths', async ({ page }) => {
  await connect(page);
  await createChat(page, fixture.cwd);
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  await page.getByRole('textbox', { name: 'Folder name' }).fill('Active work');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const folder = page.getByRole('region', { name: 'Folder Active work', exact: true });
  const before = app.agent.view.state!.sessionId;
  await prompt(page, 'slow');
  await expect(page.locator('.assistant .markdown').last()).toContainText('streaming');
  await page.locator('.session-row[aria-current="page"]').dragTo(folder);
  await expect(folder.locator('.session-row')).toHaveCount(1);
  expect(app.agent.view.state!.sessionId).toBe(before);
  expect(app.agent.view.transcript.busy).toBe(true);
  const active = app.agent.view.state!.sessionFile!;
  await expect.poll(() => app.metadata.get().sessionGroups[active]).toBeTruthy();
  const metadata = app.metadata.get();
  const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer(); data.setData('application/x-pi-canvas-session', '/not-a-native-session.jsonl'); return data;
  });
  await folder.dispatchEvent('dragover', { dataTransfer });
  await expect(folder).toHaveClass(/drop-target/);
  await folder.dispatchEvent('drop', { dataTransfer });
  await expect(folder).not.toHaveClass(/drop-target/);
  expect(app.metadata.get()).toEqual(metadata);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await page.getByLabel('Options for folder Active work', { exact: true }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(folder).toHaveCount(0);
});

test('switching sessions leaves an in-flight Pi run working in the background', async ({ page }) => {
  await connect(page);
  await createChat(page, fixture.cwd);
  await prompt(page, 'thinking-live');
  await expect(page.locator('.reasoning-preview')).toContainText('latest thought');
  const first = app.agent.view.state!.sessionFile!;
  const firstRow = page.locator(`.session-row[data-session-path=${JSON.stringify(first)}]`);
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('textbox', { name: 'Working directory' }).fill(fixture.otherCwd);
  await page.getByRole('button', { name: 'Create chat' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeEnabled();
  expect(app.agent.view.state!.sessionFile).not.toBe(first);
  await expect(firstRow.locator('.session-indicator')).toHaveAttribute('aria-label', 'Working');
  await firstRow.click();
  await expect(page.getByRole('button', { name: 'Interrupt generation' })).toBeVisible();
  await expect(page.locator('.reasoning-preview')).toContainText('latest thought');
  fixture.releaseThoughts();
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  expect(app.agent.view.transcript.messages.some(message => message.role === 'assistant' && message.stopReason === 'aborted')).toBe(false);
});

test('sidebar keyboard state persists, including a narrow dark layout', async ({ page }) => {
  await connect(page);
  await page.keyboard.press('Control+b');
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.locator('.sidebar-slot')).toHaveAttribute('inert', '');
  await expect.poll(() => app.metadata.get().sidebarCollapsed).toBe(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.locator('.sidebar')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Close sidebar', exact: true }).click({ position: { x: 360, y: 300 } });
  await expect(page.locator('.sidebar')).toBeHidden();
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: '.reference/canvas-dark-mobile.png' });
  // Leave the shared UI preferences ready for the next test/page.
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect.poll(() => app.metadata.get().sidebarCollapsed).toBe(false);
});

test('sidebar width is keyboard-resizable and persists without changing the mobile overlay', async ({ page }) => {
  await connect(page);
  const splitter = page.getByRole('separator', { name: 'Resize sidebar', exact: true });
  const sidebar = page.locator('.sidebar');
  await expect(sidebar).toHaveCSS('width', '284px');
  await splitter.focus(); await splitter.press('ArrowRight');
  await expect(sidebar).toHaveCSS('width', '300px');
  await expect.poll(() => app.metadata.get().sidebarWidth).toBe(300);
  await page.reload(); await expect(sidebar).toHaveCSS('width', '300px');
  await splitter.dblclick();
  await expect(sidebar).toHaveCSS('width', '284px');
  await expect.poll(() => app.metadata.get().sidebarWidth).toBe(284);
});

test('real DOM semantic selection grows and reverses in textarea, formatted Markdown and code', async ({ page }) => {
  await connect(page);
  const promptBox = page.getByRole('textbox', { name: 'Prompt', exact: true });
  const text = 'First sentence here. Second sentence there.\n\nNext paragraph.';
  await promptBox.fill(text);
  await promptBox.evaluate(element => { const node = element as HTMLTextAreaElement; node.focus(); node.setSelectionRange(9, 9); });
  const textareaSelection = () => promptBox.evaluate(element => {
    const node = element as HTMLTextAreaElement;
    return { start: node.selectionStart, end: node.selectionEnd, text: node.value.slice(node.selectionStart, node.selectionEnd) };
  });
  const grow = () => page.keyboard.press('Alt+Shift+ArrowUp');
  const shrink = () => page.keyboard.press('Alt+Shift+ArrowDown');
  await grow(); expect((await textareaSelection()).text).toBe('sentence');
  await grow(); expect((await textareaSelection()).text).toBe('First sentence here.');
  await grow(); expect((await textareaSelection()).text).toBe('First sentence here. Second sentence there.');
  await grow(); expect((await textareaSelection()).text).toBe(text);
  await shrink(); await shrink(); await shrink(); await shrink();
  expect(await textareaSelection()).toMatchObject({ start: 9, end: 9, text: '' });

  await page.evaluate(() => {
    (document.activeElement as HTMLElement).blur();
    const article = document.createElement('article');
    article.dataset.message = ''; article.id = 'selection-fixture';
    article.style.cssText = 'position:fixed;top:120px;left:330px;width:600px;background:white;color:black;z-index:10;padding:20px';
    article.innerHTML = '<blockquote><p>First <strong>sentence</strong> here. Second sentence there.</p><p>Another paragraph.</p></blockquote><p>Last paragraph.</p>';
    document.body.append(article);
    window.getSelection()!.collapse(article.querySelector('strong')!.firstChild, 3);
  });
  const selected = () => page.evaluate(() => window.getSelection()!.toString());
  await grow(); expect(await selected()).toBe('sentence');
  await grow(); expect(await selected()).toBe('First sentence here.');
  await grow(); expect(await selected()).toContain('Second sentence there.');
  expect(await selected()).not.toContain('Another paragraph.');
  await grow(); expect(await selected()).toContain('Another paragraph.');
  expect(await selected()).not.toContain('Last paragraph.');
  await grow(); expect(await selected()).toContain('Last paragraph.');
  await shrink(); await shrink(); await shrink(); await shrink(); await shrink();
  expect(await selected()).toBe('');
  expect(await page.evaluate(() => window.getSelection()!.anchorOffset)).toBe(3);

  await page.evaluate(() => {
    const text = document.querySelector('#selection-fixture strong')!.firstChild!;
    window.getSelection()!.setBaseAndExtent(text, 6, text, 1);
  });
  await grow(); expect(await selected()).toBe('sentence');
  expect(await page.evaluate(() => window.getSelection()!.anchorOffset > window.getSelection()!.focusOffset)).toBe(true);
  await shrink(); expect(await selected()).toBe('enten');
  await grow();
  // Streaming / a DOM replacement invalidates shrink history instead of restoring a stale Range.
  await page.evaluate(() => document.querySelector('#selection-fixture > p')!.append(' More streamed text.'));
  await shrink(); expect(await selected()).toBe('sentence');
  await page.evaluate(() => window.getSelection()!.collapse(document.querySelector('#selection-fixture > p')!.firstChild!, 2));
  await shrink(); expect(await selected()).toBe('');

  await page.evaluate(() => {
    const article = document.getElementById('selection-fixture')!;
    article.innerHTML = '<pre><code><span>const </span><span>value</span><span> = 1;</span></code></pre><p>Outside code.</p>';
    window.getSelection()!.collapse(article.querySelectorAll('span')[1].firstChild, 2);
  });
  await grow(); expect(await selected()).toBe('value');
  await grow(); expect(await selected()).toContain('const value = 1;');
  expect(await selected()).not.toContain('Outside code.');
  await grow(); expect(await selected()).toContain('Outside code.');
});
