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
    expect(fixture.requests.filter(request => request.method === 'mcpServerStatus/list')).toHaveLength(1);
    expect(new Set(remoteAssets)).toEqual(new Set([src]));

    const response = await page.request.get(app.url + '/api/mcp-icon?session=wrong&server=openai_developer_docs');
    expect(response.status()).toBe(404);
    expect(fixture.requests.filter(request => request.method === 'mcpServerStatus/list')).toHaveLength(1);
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
    const menu = page.getByRole('button', { name: 'MCP', exact: true });
    const panel = page.locator('.mcp-popover');
    const picker = panel.getByLabel('Choose icon for openai_developer_docs');
    await menu.click();
    await expect(panel.getByLabel('Choose icon for other', { exact: true })).toBeVisible();
    await expect(panel.locator('img')).toHaveCount(0);
    await picker.setInputFiles({ name: 'icon.png', mimeType: 'image/png', buffer: testPng });
    await expect(panel.locator('img')).toHaveAttribute('src', 'data:image/png;base64,' + testPng.toString('base64'));
    await panel.getByRole('button', { name: 'Close MCP' }).click();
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
    await menu.click();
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
