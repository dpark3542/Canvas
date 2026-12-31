import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

const fence = (spec: unknown) => ['```jsxgraph', JSON.stringify(spec, null, 2), '```'].join('\n');
const diagram = fence({ bounds: [-4, 3, 4, -3], elements: [
  { id: 'A', type: 'point', at: [-2, -1] },
  { id: 'B', type: 'point', at: [2, 1] },
  { id: 'AB', type: 'segment', refs: ['A', 'B'] },
  { id: 'M', type: 'midpoint', refs: ['A', 'B'] },
], steps: [{ label: 'Start at A', active: 'A' }, { label: 'Visit midpoint', active: 'M', highlight: ['AB'] }] });
const plot = fence({ sliders: [{ name: 'a', min: -2, max: 2, value: 1 }], plots: ['a*x^2'] });

test('JSXGraph draws linked geometry, plays frames, updates plots, and does not render in notes', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Interactive examples\n\n' + diagram + '\n\n' + plot + '\n\n' + fence({ plots: ['alert(1)'] }));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const reply = page.getByRole('article', { name: 'Codex message' }).last();
    const geometry = reply.locator('.jsxgraph-diagram').nth(0);
    const geometrySvg = geometry.locator('.jsxgraph-board svg');
    const point = geometrySvg.locator('ellipse').first();
    const segment = geometrySvg.locator('line').first();
    await expect(point).toBeVisible();
    await expect(geometry.getByRole('button', { name: 'Expand JSXGraph diagram' })).toBeVisible();
    const firstX = await segment.getAttribute('x1') ?? '';
    await point.scrollIntoViewIfNeeded();
    const at = await point.boundingBox();
    expect(at).not.toBeNull();
    if (!at) throw new Error('missing point');
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2 + 45, at.y + at.height / 2 - 20, { steps: 8 });
    await page.mouse.up();
    await expect(segment).not.toHaveAttribute('x1', firstX);
    const draggedX = await segment.getAttribute('x1') ?? '';
    await geometry.getByRole('button', { name: 'Step', exact: true }).click();
    await expect(geometry.getByRole('status')).toHaveText('Visit midpoint');
    await expect(segment).toHaveAttribute('x1', draggedX);
    await geometry.getByRole('button', { name: 'Back', exact: true }).click();
    await geometry.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(geometry.getByRole('status')).toHaveText('Visit midpoint');

    const chart = reply.locator('.jsxgraph-diagram').nth(1);
    const path = chart.locator('path[stroke="#2563eb"]').first();
    await expect(path).toBeAttached();
    const initialPath = await path.getAttribute('d') ?? '';
    await chart.getByRole('slider', { name: 'a', exact: true }).press('Home');
    await expect(chart.locator('output')).toHaveText('-2');
    await expect(path).not.toHaveAttribute('d', initialPath);
    await expect(reply.locator('.jsxgraph-diagram').nth(2)).toContainText('Couldn’t render JSXGraph.');

    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const note = page.getByRole('textbox', { name: 'Private notes' });
    await note.fill(diagram);
    await note.press('Enter');
    const saved = page.getByRole('list', { name: 'Saved notes' });
    await expect(saved).toContainText('midpoint');
    await expect(saved.locator('.jsxgraph-board')).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});

test('JSXGraph composes geometry and parametric curves on a narrow screen', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.text().includes('error compiling function')) errors.push(message.text()); });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('A construction\n\n' + fence({ elements: [
      { id: 'A', type: 'point', at: [0, 0], fixed: true },
      { id: 'B', type: 'point', at: [2, 0] },
      { id: 'C', type: 'point', at: [1, 2] },
      { id: 'c', type: 'circle', refs: ['A', 'B'] },
      { id: 'p', type: 'polygon', refs: ['A', 'B', 'C'] },
      { id: 'l', type: 'line', refs: ['A', 'B'] },
      { id: 'v', type: 'arrow', refs: ['B', 'C'] },
      { id: 'I', type: 'intersection', refs: ['c', 'l'] },
      { id: 'G', type: 'glider', at: [1, 1], refs: ['c'] },
      { id: 'f', type: 'curve', domain: [0, 6.28], fx: '3*cos(t)', fy: 'sin(2*t)' },
    ] }));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const diagram = page.getByRole('article', { name: 'Codex message' }).last().locator('.jsxgraph-diagram');
    const svg = diagram.locator('.jsxgraph-board svg');
    for (const label of ['A', 'B', 'C', 'I', 'G']) await expect(svg.getByText(label, { exact: true })).toBeVisible();
    await expect(svg.locator('polygon')).toBeVisible();
    await expect(svg.locator('path[stroke="#2563eb"]').first()).toBeVisible();
    expect((await svg.boundingBox())?.width).toBeLessThan(390);
    expect(errors).toEqual([]);
  } finally { await app.close(); await fixture.close(); }
});
