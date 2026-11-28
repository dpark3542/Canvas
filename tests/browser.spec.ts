import { test, expect, type Page } from '@playwright/test';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';
import { HISTORY_PAGE_SIZE } from '../server/history.ts';

let fixture: Awaited<ReturnType<typeof createFixture>>;
let app: Awaited<ReturnType<typeof createCanvasServer>>;
let previous: string | undefined;
test.beforeAll(async () => {
  fixture = await createFixture();
  previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: fixture.root + '/ui' });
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

test('Codex-like UI: native stream, rendering, folders, extensions, usage, reconnect and interrupt', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await connect(page);
  await createChat(page, fixture.cwd);
  await expect(page.getByText('Native extension loaded', { exact: true })).toBeVisible();
  await prompt(page, 'rich use-tool');
  await expect(page.getByRole('button', { name: 'Interrupt generation' })).toBeVisible();
  await expect(page.locator('.assistant h2')).toHaveText('A small, native interface');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(page.locator('.katex-display')).toHaveCount(1);
  await expect(page.locator('.katex')).toHaveCount(2);
  await expect(page.locator('[data-streamdown="mermaid"] svg')).toBeVisible();
  await expect(page.locator('[data-streamdown="code-block-body"]')).toContainText('const canvas');
  const colors = await page.locator('[data-streamdown="code-block-body"] span[style]').evaluateAll(nodes => [...new Set(nodes.map(node => getComputedStyle(node).color))]);
  expect(colors.length).toBeGreaterThan(1);
  expect(await page.evaluate(() => (window as unknown as { canvasInjected?: boolean }).canvasInjected)).toBeUndefined();
  await expect(page.locator('.thinking > .markdown')).toHaveCount(0);
  await expect(page.locator('.tool-body')).toHaveCount(0);
  await page.locator('.thinking > summary').first().click();
  await expect(page.getByText('Checking the local session.', { exact: false }).first()).toBeVisible();
  const exploration = page.locator('.activity-group').first();
  if (await exploration.getAttribute('open') === null) await exploration.locator(':scope > summary').click();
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
  // The native select remains available for keyboard/non-drag workflows.
  await page.getByLabel('Options for Proof of concept', { exact: true }).click();
  await page.getByRole('combobox', { name: 'Folder for Proof of concept' }).selectOption({ label: 'Unfiled' });
  await expect(folder.locator('.session-row')).toHaveCount(0);
  await folderToggle.click();
  await page.locator('.session-row').filter({ hasText: 'Proof of concept' }).dragTo(folderToggle);
  await expect(folderToggle).toHaveAttribute('aria-expanded', 'true');
  await folderToggle.click();
  await page.reload();
  await expect(folderToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.session-row').filter({ hasText: 'Proof of concept' })).toHaveCount(0);
  await folderToggle.click();
  await expect(page.locator('[data-streamdown="mermaid"] svg')).toBeVisible();
  await expect.poll(() => page.locator('[data-streamdown="code-block-body"] span[style]').evaluateAll(nodes => new Set(nodes.map(node => getComputedStyle(node).color)).size)).toBeGreaterThan(1);
  await page.screenshot({ path: '.reference/canvas-conversation.png', fullPage: true });

  // A standard Pi extension command is handled without an agent run.
  await prompt(page, '/ask');
  await expect(page.getByRole('dialog', { name: 'Fixture confirmation' })).toBeVisible();
  await page.getByRole('button', { name: 'Yes', exact: true }).click();
  await page.getByRole('dialog', { name: 'Fixture input' }).getByRole('textbox').fill('Canvas');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Fixture editor' }).getByRole('textbox')).toHaveValue('Hello Canvas');
  await page.getByRole('dialog', { name: 'Fixture editor' }).getByRole('textbox').fill('Native dialogs work.');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText('Native dialogs work.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await prompt(page, '/usage-fixture');
  const usage = page.getByRole('status', { name: 'Usage', exact: true });
  await expect(usage.locator('.usage-row')).toHaveCount(3);
  await expect(usage.locator('.usage-row').nth(0)).toHaveText('5 hr 12.5% used Reset 8:00 PM');
  await expect(usage.locator('.usage-row').nth(1)).toHaveText('Week 48.2% used Reset Fri 8:00 PM');
  const manualReset = usage.locator('.usage-manual-reset');
  await expect(manualReset).toHaveText('Reset Nov 30, 8:00 PM');
  expect((await manualReset.boundingBox())!.y).toBeGreaterThan((await usage.locator('.usage-row').nth(1).boundingBox())!.y);
  await expect(page.locator('.sidebar-footer')).not.toContainText(/Next reset|Weekly reset|Reset credits|Updated|Local · Pi/);
  await expect(page.locator('.sidebar-version')).toHaveCount(0);
  for (const row of await usage.locator('.usage-row').all()) {
    const quota = (await row.locator('span').first().boundingBox())!;
    const reset = (await row.locator('span').last().boundingBox())!;
    expect(Math.abs(quota.y - reset.y)).toBeLessThan(1);
    expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await expect(page.locator('.composer-area')).not.toContainText('5 hr 12.5% used');
  await expect(page.locator('[data-streamdown="mermaid"] svg')).toBeVisible();
  await page.screenshot({ path: '.reference/canvas-usage.png', fullPage: true });
  await page.reload();
  await expect(usage).toContainText('5 hr 12.5% used');
  await expect(manualReset).toHaveText('Reset Nov 30, 8:00 PM');
  await page.getByLabel('Options for folder Personal', { exact: true }).click();
  await page.getByRole('button', { name: 'Remove folder', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Personal', exact: true })).toHaveCount(0);
  await expect(page.locator('.session-row').filter({ hasText: 'Proof of concept' })).toBeVisible();

  await createChat(page, fixture.otherCwd);
  await prompt(page, 'hello');
  await expect(page.locator('.assistant .markdown').last()).toContainText('Canvas ready.');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await page.locator('.session-row').filter({ hasText: 'Proof of concept' }).click();
  await expect(page.locator('.session-header strong')).toHaveText('Proof of concept');
  await expect(page.getByText('Native dialogs work.', { exact: true })).toBeVisible();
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

test('compact tool activity keeps live identities, raw details, errors and manual disclosures', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await connect(page);
  await createChat(page, fixture.cwd);
  await prompt(page, 'activity-tools');
  const command = page.locator('.tool-block').filter({ has: page.locator('.command-hint') });
  await expect(command).toHaveAttribute('data-tool-state', 'running');
  await expect(command.locator('.tool-label')).toHaveText('Running');
  await expect(command.locator('.tool-label')).toHaveCSS('animation-name', 'activity-shimmer');
  await expect(page.locator('.tool-preview').last()).toHaveText('reading configuration\nrunning tests\nwaiting for release');
  await expect(page.locator('.tool-body')).toHaveCount(0);
  const group = page.locator('.activity-group');
  await expect(group.locator('.activity-count')).toHaveText('3 files');
  await expect(group.locator('.activity-error')).toHaveText('1 failed');
  if (await group.getAttribute('open') === null) await group.locator(':scope > summary').click();
  const calls = group.locator('.tool-block');
  await expect(calls).toHaveCount(3);
  await expect(calls.nth(0).locator('.tool-hint')).toHaveText('hello.txt');
  await expect(calls.nth(1).locator('.tool-hint')).toHaveText('guide.md');
  await expect(calls.nth(2)).toHaveAttribute('data-tool-state', 'error');
  await expect(calls.nth(2).locator('.tool-label')).toHaveText('Read failed');
  await calls.first().locator(':scope > summary').click();
  await expect(calls.first().locator('.tool-output')).toContainText('native-tool-result');
  await group.locator(':scope > summary').click();
  await command.locator(':scope > summary').click();
  await expect(command.locator('.tool-arguments')).toContainText('printf');
  await expect(command.locator('.tool-output')).toContainText('waiting for release');
  await expect(page.locator('.tool-preview').last()).toBeHidden();
  const retained = await command.evaluate(node => {
    (window as unknown as { retainedTool: Element }).retainedTool = node;
    const text = node.querySelector('.tool-arguments')!.firstChild!;
    window.getSelection()!.setBaseAndExtent(text, 0, text, 8);
    return window.getSelection()!.toString();
  });
  await fixture.releaseTools();
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(command).toHaveAttribute('data-tool-state', 'complete');
  await expect(command.locator('.tool-label')).toHaveText('Ran');
  await expect(command.locator('.tool-label')).toHaveCSS('animation-name', 'none');
  await expect(command).toHaveAttribute('open', '');
  await expect(group).not.toHaveAttribute('open', '');
  expect(await command.evaluate(node => node === (window as unknown as { retainedTool: Element }).retainedTool)).toBe(true);
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe(retained);
  await group.locator(':scope > summary').click();
  await expect(calls.first()).toHaveAttribute('open', '');
  await calls.first().locator(':scope > summary').click();
  await command.locator(':scope > summary').click();
  await expect(page.locator('.tool-preview').last()).toHaveText('running tests\nwaiting for release\nchecks passed');
  await page.screenshot({ path: '.reference/canvas-tool-activity.png', fullPage: true, animations: 'disabled' });
  expect(errors).toEqual([]);
});

test('nested parallel calls stay correlated and disclose independently across reconnect', async ({ page }) => {
  await connect(page);
  await createChat(page, fixture.cwd);
  await prompt(page, 'nested-tools');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  const parent = page.locator('.tool-block').filter({ has: page.locator('.tool-hint', { hasText: 'fixture_nested' }) });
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
  const command = page.locator('.tool-block').filter({ has: page.locator('.command-hint') });
  await expect(command).toHaveAttribute('data-tool-state', 'running');
  const label = command.locator('.tool-label');
  await expect(label).toHaveCSS('animation-name', 'none');
  await expect(label).toHaveCSS('background-image', 'none');
  expect(await label.evaluate(node => getComputedStyle(node).color)).not.toBe('rgba(0, 0, 0, 0)');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(sidebar).toBeHidden();
  expect(app.agent.view.transcript.busy).toBe(true);
  await page.getByRole('button', { name: 'Interrupt generation' }).click();
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
  await expect(command).not.toHaveAttribute('data-tool-state', 'running');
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
  await expect(page.locator('.activity')).toBeEmpty();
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
  await page.getByRole('combobox', { name: 'Pi commands' }).selectOption('ask');
  const input = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await expect(input).toHaveValue('/ask ');
  await input.fill(''); await input.blur();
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
  await expect(page.locator('.thinking > .markdown')).toHaveCount(0);
  const exploration = page.locator('.activity-group').last();
  await exploration.locator(':scope > summary').click();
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
  await expect(exploration).toHaveAttribute('open', '');
  expect(requests.length).toBe(1);
  await page.keyboard.press('Alt+Shift+ArrowUp');
  expect(await page.evaluate(() => window.getSelection()!.toString())).toContain('Saved reply number 66.');
  await page.keyboard.press('Alt+Shift+ArrowDown');
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe(retained.selected);

  await prompt(page, 'slow');
  await expect(page.locator('.assistant .markdown').last()).toContainText('streaming');
  await conversation.evaluate(node => { node.scrollTop = 80; });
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
  await page.getByRole('button', { name: 'Remove folder', exact: true }).click();
  await expect(folder).toHaveCount(0);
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
