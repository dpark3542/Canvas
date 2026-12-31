import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

const drawing = [
  '```tikz',
  String.raw`\begin{tikzpicture}[scale=1.15]
    \draw[->] (-.2,0) -- (4.2,0) node[right] {$x$};
    \draw[->] (0,-.2) -- (0,2.6) node[above] {$y$};
    \draw[blue,thick,domain=0:4,samples=40] plot (\x,{0.14*\x*\x});
    \draw[dashed] (3,0) node[below] {$a$} -- (3,1.26) -- (0,1.26) node[left] {$f(a)$};
    \fill[blue] (3,1.26) circle (2pt);
    \node[blue] at (3.1,2.25) {$y=f(x)$};
  \end{tikzpicture}`,
  '```',
].join('\n');

test('renders a static TikZ drawing inline in chat, not in notes', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Graph a quadratic.\n\n' + drawing);
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const assistant = page.getByRole('article', { name: 'Codex message' }).last();
    const image = assistant.getByRole('img', { name: 'TikZ diagram' });
    await expect(image).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(80);
    await expect(assistant.getByRole('button', { name: 'Expand TikZ diagram' })).toBeVisible();

    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const note = page.getByRole('textbox', { name: 'Private notes' });
    await note.fill(drawing);
    await note.press('Enter');
    const saved = page.getByRole('list', { name: 'Saved notes' });
    await expect(saved).toContainText('tikzpicture');
    await expect(saved.getByRole('img', { name: 'TikZ diagram' })).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});

const fenced = (source: string) => '```tikz\n' + source + '\n```';

test('multiple diagrams decode, a TeX error shows its diagnostic, and later diagrams render', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill(['Render these diagrams.',
      fenced(String.raw`\begin{tikzpicture}\node {\texttt{\&nbsp;}};\end{tikzpicture}`),
      fenced(String.raw`\begin{tikzpicture}\node {\canvasUnknownCommand};\end{tikzpicture}`),
      fenced(String.raw`\begin{tikzpicture}
        \node[draw] (root) {root};
        \node[draw,below=of root] (leaf) {leaf};
        \draw[-{Stealth}] (root) -- (leaf);
      \end{tikzpicture}`),
    ].join('\n\n'));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const assistant = page.getByRole('article', { name: 'Codex message' }).last();
    const diagrams = assistant.locator('.tikz-diagram');
    await expect(diagrams).toHaveCount(3);
    for (const index of [0, 2]) {
      const image = diagrams.nth(index).getByRole('img', { name: 'TikZ diagram' });
      await expect.poll(() => image.evaluate(async node => {
        const img = node as HTMLImageElement;
        await img.decode();
        return img.naturalWidth > 0 && img.naturalHeight > 0;
      }), { timeout: 30_000 }).toBe(true);
    }
    await expect(diagrams.nth(1).getByRole('status')).toContainText('Undefined control sequence');
    await expect(diagrams.nth(1).locator('code')).toContainText('canvasUnknownCommand');
  } finally { await app.close(); await fixture.close(); }
});

test('an undecodable successful API response falls back to copyable source', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.route('**/api/tikz', route => route.fulfill({ json: { image: Buffer.from('<svg>broken').toString('base64') } }));
    await app.agent.open({ cwd: fixture.cwd });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Render this diagram.\n\n' + drawing);
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const diagram = page.getByRole('article', { name: 'Codex message' }).last().locator('.tikz-diagram');
    await expect(diagram.getByRole('status')).toContainText('The browser could not decode the TikZ SVG.');
    await expect(diagram.getByRole('img')).toHaveCount(0);
    await expect(diagram.locator('code')).toContainText('tikzpicture');
    await expect(diagram.getByRole('button', { name: 'Copy TikZ source' })).toBeEnabled();
  } finally { await app.close(); await fixture.close(); }
});
