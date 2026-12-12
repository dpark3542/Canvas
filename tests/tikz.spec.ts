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
    await expect(assistant.getByRole('button', { name: 'Bookmark diagram' })).toBeVisible();

    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const note = page.getByRole('textbox', { name: 'Private notes' });
    await note.fill(drawing);
    await note.press('Enter');
    const saved = page.getByRole('list', { name: 'Saved notes' });
    await expect(saved).toContainText('tikzpicture');
    await expect(saved.getByRole('img', { name: 'TikZ diagram' })).toHaveCount(0);
  } finally { await app.close(); await fixture.close(); }
});
