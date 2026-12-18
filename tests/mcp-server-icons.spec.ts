import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, testPng } from './fixture.ts';

test('an MCP server icon is shared by its tools without changing native icons or other sessions', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const host = 'https://mcp.example.invalid';
    const src = host + '/docs.png';
    fixture.codex.mcpServerStatuses = [{
      name: 'openai_developer_docs', httpOrigin: host, serverInfo: { icons: [{ src }] },
      tools: { search: { title: 'Search Documentation', icons: [{ src: host + '/ignore-tool-icon.png' }] }, fetch: { annotations: { title: 'Read Documentation' } } },
    }];
    const remoteAssets: string[] = [];
    await page.route('https://mcp.example.invalid/**', route => {
      remoteAssets.push(route.request().url());
      return route.fulfill({ body: testPng, contentType: 'image/png' });
    });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('codex-tool-activity');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(page.getByText('All fixture tools completed.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const group = page.locator('summary').filter({ hasText: 'Used OpenAI Developer Docs' });
    await expect(group.locator('img')).toHaveAttribute('src', src);
    await expect.poll(() => group.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await group.click();
    const tools = group.locator('..').locator('.tool-block > summary');
    await expect(tools.locator('img')).toHaveCount(2);
    await expect(tools.locator('.tool-name-compact')).toHaveText(['Search Documentation', 'Read Documentation']);
    await tools.first().click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(overlay.locator(':scope > summary .tool-name-full')).toHaveText('OpenAI Developer Docs · Search Documentation');
    await page.keyboard.press('Escape');
    for (const image of await tools.locator('img').all()) await expect(image).toHaveAttribute('src', src);
    const shell = page.locator('.tool-block > summary').filter({ hasText: 'npm test' });
    await expect(shell.locator('img')).toHaveCount(0);
    await expect(shell.locator('.tool-symbol svg')).toHaveCount(1);
    expect(fixture.requests.filter(request => request.method === 'mcpServerStatus/list' && !!(request.params as { serverName?: string }).serverName)).toHaveLength(1);
    expect(new Set(remoteAssets)).toEqual(new Set([src]));

    const response = await page.request.get(app.url + '/api/mcp-icon?session=wrong&server=openai_developer_docs');
    expect(response.status()).toBe(404);
    expect(fixture.requests.filter(request => request.method === 'mcpServerStatus/list' && !!(request.params as { serverName?: string }).serverName)).toHaveLength(1);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('MCP menu sets and resets a shared icon for a listed server without editing Codex', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    fixture.codex.mcpServerStatuses = [
      { name: 'openai_developer_docs', serverInfo: { icons: [] }, tools: {} },
      { name: 'other', serverInfo: { icons: [] }, tools: {} },
    ];
    await page.goto(`${app.url}/#${app.token}`);
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const openMcp = async () => {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
    };
    const panel = settings.getByRole('tabpanel', { name: 'MCP' });
    const picker = panel.getByLabel('Choose icon for openai_developer_docs');
    await openMcp();
    await expect(panel.getByLabel('Choose icon for other', { exact: true })).toBeVisible();
    await expect(panel.locator('img')).toHaveCount(0);
    await picker.setInputFiles({ name: 'icon.png', mimeType: 'image/png', buffer: testPng });
    await expect(panel.locator('img')).toHaveAttribute('src', 'data:image/png;base64,' + testPng.toString('base64'));
    await settings.getByRole('button', { name: 'Close dialog' }).click();
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('codex-tool-activity');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(page.getByText('All fixture tools completed.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const group = page.locator('summary').filter({ hasText: 'Used OpenAI Developer Docs' });
    await expect(group.locator('img')).toHaveAttribute('src', 'data:image/png;base64,' + testPng.toString('base64'));
    await group.click();
    const row = group.locator('..').locator('.tool-block > summary').first();
    await expect(row.locator('img')).toHaveCount(1);
    await row.click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    const args = overlay.locator('.tool-arguments[data-language=json]');
    await expect(args.locator('span[style*="color"]').first()).toBeVisible();
    expect(await args.textContent()).toBe('{\n  "query": "sandbox"\n}');
    const output = overlay.getByRole('region', { name: 'Tool output' });
    await expect(output.locator('pre:not([data-language])')).toHaveText('Fixture documentation');
    const structured = output.locator('pre[data-language=json]').first();
    await expect(structured.locator('span[style*="color"]').first()).toBeVisible();
    expect(await structured.textContent()).toBe(JSON.stringify({ matches: [{ id: 7, ready: true }] }, null, 2));
    expect(await output.locator('pre[data-language=json]').last().textContent()).toBe('{\n  "large": 9007199254740993\n}');
    await page.keyboard.press('Escape');
    await page.reload();
    await openMcp();
    await expect(panel.locator('img')).toHaveCount(1);
    await panel.getByRole('button', { name: 'Reset icon for openai_developer_docs' }).click();
    await expect(panel.locator('img')).toHaveCount(0);
    expect(fixture.requests.filter(request => request.method.startsWith('mcp') && request.method !== 'mcpServerStatus/list')).toHaveLength(0);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('MCP inventory warms before opening and reopens without waiting for another native request', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    fixture.codex.mcpServerStatuses = [{ name: 'openai_developer_docs', tools: {} }, { name: 'project_tools', tools: {} }];
    let requests = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/mcp-servers?*', async route => {
      requests++;
      await barrier;
      await route.continue();
    });
    await page.goto(`${app.url}/#${app.token}`);
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const openMcp = async () => {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
    };
    await expect.poll(() => requests).toBe(1);
    const panel = settings.getByRole('tabpanel', { name: 'MCP' });
    await expect(panel).toBeHidden();
    await openMcp();
    await expect(panel.getByText('Loading…')).toBeVisible();
    await settings.getByRole('button', { name: 'Close dialog' }).click();
    const response = page.waitForResponse(r => r.url().includes('/api/mcp-servers?'));
    release();
    await response;
    await openMcp();
    await expect(panel.getByLabel('Choose icon for project_tools')).toBeVisible();
    await expect(panel.getByText('Loading…')).toHaveCount(0);
    expect(requests).toBe(1);
    if (process.env.CANVAS_MCP_SCREENSHOT) await settings.screenshot({ path: process.env.CANVAS_MCP_SCREENSHOT });
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('MCP inventory caches each chat separately and reuses its warm list when switching back', async ({ page }) => {
  const fixture = await createFixture();
  const a = fixture.codex.seedHistory(fixture.cwd, 1), b = fixture.codex.seedHistory(fixture.cwd, 2);
  const request = fixture.codex.request.bind(fixture.codex);
  const loaded: string[] = [];
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'mcpServerStatus/list') {
      const { threadId } = params as { threadId: string };
      loaded.push(threadId);
      return { data: [{ name: threadId === a.id ? 'server_a' : 'server_b', tools: {} }], nextCursor: null } as T;
    }
    return request<T>(method, params);
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.agent.open({ path: a.id });
    await page.goto(`${app.url}/#${app.token}`);
    const settings = page.getByRole('dialog', { name: 'Settings' });
    const openMcp = async () => {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
    };
    const panel = settings.getByRole('tabpanel', { name: 'MCP' });
    await openMcp();
    await expect(panel.getByLabel('Choose icon for server_a')).toBeVisible();
    await settings.getByRole('button', { name: 'Close dialog' }).click();
    await page.locator(`[data-session-path="${b.id}"]`).click();
    await openMcp();
    await expect(panel.getByLabel('Choose icon for server_b')).toBeVisible();
    await expect(panel.getByLabel('Choose icon for server_a')).toHaveCount(0);
    await settings.getByRole('button', { name: 'Close dialog' }).click();
    await page.locator(`[data-session-path="${a.id}"]`).click();
    await openMcp();
    await expect(panel.getByLabel('Choose icon for server_a')).toBeVisible();
    expect(loaded).toEqual([a.id, b.id]);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
