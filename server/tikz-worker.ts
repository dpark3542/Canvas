import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { once } from 'node:events';
import { parentPort } from 'node:worker_threads';
import type { TikzResult } from './tikz.ts';

const require = createRequire(import.meta.url);
const { default: tex2svg, load } = require('node-tikzjax') as typeof import('node-tikzjax');
const tikzRequire = createRequire(require.resolve('node-tikzjax'));
// Use the same HTML DOM implementation as node-tikzjax, which returns outerHTML.
const { JSDOM } = tikzRequire('jsdom') as { JSDOM: new (html: string) => { window: Window & typeof globalThis } };
const fontDir = resolve(dirname(require.resolve('node-tikzjax')), '../css');
const port = parentPort!;
const post = (result: TikzResult) => port.postMessage(result);
async function render() {
  let stage = 'startup';
  let diagnostic = '';

  try {
    await load();
    const request = once(port, 'message');
    port.postMessage('ready');
    const [picture] = await request;
    // TikZJax runs TeX in WASM, with only its bundled TeX files in memory.
    // Never use a shell, system TeX, or a path supplied by the transcript.
    const source = '\\begin{document}\n' + picture + '\n\\end{document}';
    stage = 'compilation';
    // Capture only the first TeX error line, not the input or entire transcript.
    // This worker handles exactly one request, so the override is isolated.
    const log = console.log;
    let html: string;
    try {
      console.log = (line: unknown) => {
        if (!diagnostic && typeof line === 'string' && line.startsWith('! ')) diagnostic = line.slice(2, 302).trim();
      };
      html = await tex2svg(source, { disableOptimize: true, showConsole: true, tikzLibraries: 'positioning,arrows.meta,calc,fit,trees' });
    } finally { console.log = log; }
    if (Buffer.byteLength(html) > 512 * 1024) {
      post({ error: 'TikZ diagram exceeds the SVG size limit (512 KiB).', status: 422 });
      return;
    }
    stage = 'SVG conversion';
    // outerHTML is HTML syntax (e.g. &nbsp;), not necessarily valid XML. SVG
    // loaded as an image must be standalone XML, so serialize the SVG DOM and
    // validate it before returning a successful response.
    const { window } = new JSDOM('');
    let svg: string;
    try {
      const element = window.document.createRange().createContextualFragment(html).querySelector('svg');
      if (!element || element.namespaceURI !== 'http://www.w3.org/2000/svg') throw new Error();
      const bounds = element.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
      if (!bounds || bounds.length !== 4 || !bounds.every(Number.isFinite) || bounds[2] <= 0 || bounds[3] <= 0) throw new Error();
      stage = 'font embedding';
      // SVG image mode cannot fetch fonts from the page. Embed only the fonts
      // this diagram uses, selected from the dependency's own font manifest.
      const families = new Set([...element.querySelectorAll('[font-family]')].map(node => node.getAttribute('font-family')));
      if (families.size) {
        const manifest = await readFile(resolve(fontDir, 'fonts.css'), 'utf8');
        const rules: string[] = [];
        for (const [, family, file] of manifest.matchAll(/font-family: ([a-z\d]+); src: url\('bakoma\/ttf\/([a-z\d]+\.ttf)'\)/g)) {
          if (!families.has(family)) continue;
          const font = await readFile(resolve(fontDir, 'bakoma/ttf', file));
          rules.push(`@font-face{font-family:${family};src:url(data:font/ttf;base64,${font.toString('base64')})}`);
        }
        if (rules.length) {
          const style = window.document.createElementNS(element.namespaceURI, 'style');
          style.textContent = rules.join('');
          element.prepend(style);
        }
      }
      stage = 'SVG conversion';
      svg = new window.XMLSerializer().serializeToString(element);
      const parsed = new window.DOMParser().parseFromString(svg, 'image/svg+xml');
      if (parsed.documentElement.localName !== 'svg' || parsed.querySelector('parsererror')) throw new Error();
    } finally { window.close(); }
    if (Buffer.byteLength(svg) > 1024 * 1024) {
      post({ error: 'TikZ diagram exceeds the font-embedded SVG size limit (1 MiB).', status: 422 });
    } else post({ image: Buffer.from(svg).toString('base64') });
  } catch {
    post({ error: stage === 'compilation' && diagnostic ? `TikZ compilation failed: ${diagnostic}` : `TikZ ${stage} failed.`, status: stage === 'startup' ? 500 : 422 });
  }
}
await render();
