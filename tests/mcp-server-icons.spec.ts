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
      tools: { search: { icons: [{ src: host + '/ignore-tool-icon.png' }] } },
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
