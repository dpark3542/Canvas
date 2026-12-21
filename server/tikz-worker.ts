import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { once } from 'node:events';
import { parentPort } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const { default: tex2svg, load } = require('node-tikzjax') as typeof import('node-tikzjax');
const fontDir = resolve(dirname(require.resolve('node-tikzjax')), '../css');
const port = parentPort!;

try {
  await load();
  const request = once(port, 'message');
  port.postMessage('ready');
  const [picture] = await request;
  // TikZJax runs TeX in WASM, with only its bundled TeX files in memory.
  // Never use a shell, system TeX, or a path supplied by the transcript.
  const source = '\\begin{document}\n' + picture + '\n\\end{document}';
  let svg = await tex2svg(source, { disableOptimize: true });
  if (!svg.startsWith('<svg ') || Buffer.byteLength(svg) > 512 * 1024) throw new Error();
  // SVG image mode cannot fetch fonts from the page. Embed only the fonts
  // this diagram uses, selected from the dependency's own font manifest.
  const families = new Set([...svg.matchAll(/\bfont-family="([a-z\d]+)"/g)].map(match => match[1]));
  if (families.size) {
    const manifest = await readFile(resolve(fontDir, 'fonts.css'), 'utf8');
    const rules: string[] = [];
    for (const [, family, file] of manifest.matchAll(/font-family: ([a-z\d]+); src: url\('bakoma\/ttf\/([a-z\d]+\.ttf)'\)/g)) {
      if (!families.has(family)) continue;
      const font = await readFile(resolve(fontDir, 'bakoma/ttf', file));
      rules.push(`@font-face{font-family:${family};src:url(data:font/ttf;base64,${font.toString('base64')})}`);
    }
    if (rules.length) svg = svg.replace(/^<svg [^>]*>/, tag => tag + '<style>' + rules.join('') + '</style>');
  }
  if (Buffer.byteLength(svg) > 1024 * 1024) throw new Error();
  port.postMessage(Buffer.from(svg).toString('base64'));
} catch {
  port.postMessage(null);
}
