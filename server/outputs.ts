import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkStringify from 'remark-stringify';
import type { Root, RootContent, Definition, Image } from 'mdast';
import type { SessionOutput, OutputSummary } from '../shared.ts';
import { isWorkspaceVideoPath } from '../workspace-video.ts';

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkStringify);
const clean = (value: string) => value.trim().replace(/\s+/g, ' ').slice(0, 100);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function children(node: Root | RootContent): RootContent[] {
  return 'children' in node ? node.children as RootContent[] : [];
}
function plain(node: RootContent): string {
  return 'value' in node && typeof node.value === 'string' ? node.value : children(node).map(plain).join('');
}
function mediaKind(url: string): 'image' | 'video' | undefined {
  try {
    if (/^https:\/\//i.test(url)) {
      const remote = new URL(url);
      if (remote.username || remote.password) return;
      return /\.(mp4|webm)$/i.test(remote.pathname) ? 'video' : 'image';
    }
    const path = decodeURIComponent(url);
    if (isWorkspaceVideoPath(path)) return 'video';
    if (path && (/^file:/i.test(path) || !/^[a-z][a-z\d+.-]*:/i.test(path) || /^[a-z]:[\\/]/i.test(path))) return 'image';
  } catch { /* Unsupported destination. */ }
}

// Parse the completed source using the same Markdown grammar as the conversation.
// Never inspect history or the rendered DOM; retain source, not rendered HTML or media bytes.
export function extractOutputs(itemId: string, source: string, phase?: string): SessionOutput[] {
  const root = markdown.parse(source);
  const definitions = new Map<string, Definition>();
  function collect(node: Root | RootContent) {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    children(node).forEach(collect);
  }
  collect(root);
  const result: SessionOutput[] = [];
  function add(node: RootContent, kind: SessionOutput['kind'], type: string, label: string) {
    const index = result.length;
    const refs = new Set<string>();
    function references(n: RootContent) {
      if (n.type === 'imageReference' || n.type === 'linkReference') refs.add(n.identifier);
      children(n).forEach(references);
    }
    references(node);
    const needed = [...refs].map(id => definitions.get(id)).filter((def): def is Definition => !!def);
    const body = markdown.stringify({ type: 'root', children: [node, ...needed] });
    result.push({ id: hash(`${itemId}:${index}`), itemId, index, kind, type, label: clean(label) || type, source: body, media: phase !== 'commentary' });
  }
  function visit(node: RootContent) {
    if (node.type === 'code') {
      const lang = node.lang ?? '';
      const diagrams = { mermaid: 'Mermaid', tikz: 'TikZ', jsxgraph: 'JSXGraph' } as const;
      const key = lang.toLowerCase();
      const diagram = Object.hasOwn(diagrams, key) ? diagrams[key as keyof typeof diagrams] : undefined;
      const first = node.value.split('\n').find(line => line.trim()) ?? '';
      const mermaidLabel = node.value.match(/\[([^\[\]\n]+)\]/)?.[1];
      add(node, diagram ? 'diagram' : 'code', diagram ?? 'Code', diagram === 'Mermaid' ? mermaidLabel ?? 'Mermaid diagram' : diagram === 'TikZ' ? 'TikZ diagram' : diagram === 'JSXGraph' ? 'Interactive graph' : first || 'Code block');
      return;
    }
    if (node.type === 'table') {
      const header = node.children[0]?.children.slice(0, 3).map(plain).join(' / ') ?? '';
      add(node, 'table', 'Table', header || 'Table');
      children(node).forEach(visit);
      return;
    }
    if (node.type === 'image' || node.type === 'imageReference') {
      if (phase === 'commentary') return;
      const definition = node.type === 'imageReference' ? definitions.get(node.identifier) : node;
      if (!definition) return;
      const kind = mediaKind(definition.url);
      if (!kind) return;
      const image: Image = { type: 'image', url: definition.url, alt: node.alt, title: definition.title };
      const type = kind === 'image' ? 'Image' : 'Video';
      const filename = definition.url.split(/[\\/]/).at(-1)?.split(/[?#]/)[0] ?? '';
      // Images are phrasing nodes; wrap them in a paragraph for standalone Markdown.
      add({ type: 'paragraph', children: [image] }, kind, type, node.alt || definition.title || filename || type);
      return;
    }
    children(node).forEach(visit);
  }
  root.children.forEach(visit);
  return result;
}

function valid(value: unknown): value is SessionOutput {
  if (!value || typeof value !== 'object') return false;
  const v = value as SessionOutput;
  return typeof v.id === 'string' && /^[a-f0-9]{64}$/.test(v.id) && typeof v.itemId === 'string' &&
    Number.isSafeInteger(v.index) && v.index >= 0 && ['code', 'diagram', 'table', 'image', 'video'].includes(v.kind) &&
    typeof v.label === 'string' && typeof v.type === 'string' && typeof v.source === 'string' && typeof v.media === 'boolean';
}
export class OutputStore {
  private pending = Promise.resolve();
  private readonly directory: string;
  constructor(directory: string) { this.directory = directory; }
  private path(session: string) { return join(this.directory, `${hash(session)}.json`); }
  private async read(session: string): Promise<SessionOutput[]> {
    try {
      const data = JSON.parse(await readFile(this.path(session), 'utf8'));
      if (data?.version === 1 && Array.isArray(data.outputs) && data.outputs.every(valid)) return data.outputs;
    } catch { /* Missing or corrupt indexes deliberately start empty. */ }
    return [];
  }
  async list(session: string): Promise<OutputSummary[]> {
    await this.pending;
    return (await this.read(session)).map(({ source: _source, ...summary }) => summary);
  }
  async get(session: string, id: string) {
    await this.pending;
    return (await this.read(session)).find(output => output.id === id);
  }
  add(session: string, outputs: SessionOutput[]): Promise<boolean> {
    if (!outputs.length) return Promise.resolve(false);
    const task = this.pending.then(async () => {
      const old = await this.read(session);
      const known = new Set(old.map(output => output.id));
      const fresh = outputs.filter(output => !known.has(output.id));
      if (!fresh.length) return false;
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const path = this.path(session), temp = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify({ version: 1, outputs: [...fresh.reverse(), ...old] }), { mode: 0o600 });
        await rename(temp, path);
      } finally { await rm(temp, { force: true }); }
      return true;
    });
    this.pending = task.then(() => {}, () => {});
    return task;
  }
  async remove(session: string) {
    const task = this.pending.then(() => rm(this.path(session), { force: true }));
    this.pending = task.then(() => {}, () => {});
    await task;
  }
  async flush() { await this.pending; }
}
