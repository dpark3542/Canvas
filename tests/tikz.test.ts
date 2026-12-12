import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

const picture = String.raw`\begin{tikzpicture}
\draw[->] (0,0) -- (2,1) node[right] {$x^2$};
\end{tikzpicture}`;

test('TikZ renders through its authenticated endpoint into a font-complete static image', async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(() => app.close());
  const headers = { Origin: app.url, 'X-Canvas-Request': '1', 'Content-Type': 'application/json' };
  const post = (source: unknown, Cookie?: string) => fetch(app.url + '/api/tikz', {
    method: 'POST', headers: { ...headers, ...(Cookie && { Cookie }) }, body: JSON.stringify({ source }),
  });
  assert.equal((await post(picture)).status, 401);
  const connected = await fetch(app.url + '/api/connect', {
    method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + app.token },
  });
  const cookie = connected.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await post('\\begin{document}' + picture + '\\end{document}', cookie)).status, 400);
  assert.equal((await post(picture.replace('\\draw', '%'.repeat(16_384) + '\\draw'), cookie)).status, 400);

  const response = await post(picture, cookie);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /application\/json/);
  const { image } = await response.json();
  const svg = Buffer.from(image, 'base64').toString('utf8');
  assert.match(svg, /^<svg /);
  assert.match(svg, /<path /);
  assert.match(svg, /font-family="cmmi10"/);
  assert.match(svg, /@font-face\{font-family:cmmi10;src:url\(data:font\/ttf;base64,/);
});
