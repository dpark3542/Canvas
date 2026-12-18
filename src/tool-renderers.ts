import { BUILT_IN_TOOL_RENDERING_RULES, type ToolRenderingLanguage, type ToolRenderingRule } from '../tool-rendering.ts';
import { shellCommandLabel } from './shell-command.ts';

const limit = 32_000;
const lineLimit = 800;

// Read only the shape of a simple invocation. Never execute or interpolate it.
export function simpleShellArgs(command: string) {
  const body = shellCommandLabel(command);
  if (body.length > limit || /[\r\n]/.test(body)) return;
  const args: string[] = [];
  const token = /\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s"'|&;<>()]+))(?=\s|$)/gy;
  while (token.lastIndex < body.length) {
    const match = token.exec(body);
    if (!match) return;
    args.push(match[1] ?? match[2] ?? match[3]);
  }
  return args.length ? args : undefined;
}
const executable = (name: string) => name.split(/[\\/]/).at(-1)?.replace(/\.exe$/i, '').toLowerCase();
export function selectToolRenderingRule(rules: readonly ToolRenderingRule[], name: string, command: string, server?: string, shell = false) {
  const args = shell && !server ? simpleShellArgs(command) : undefined;
  const app = args && executable(args[0]);
  const matches = (rule: ToolRenderingRule) => {
    if (rule.match === 'mcp') return !!server && rule.target === `${server}/${name.startsWith(server + '.') ? name.slice(server.length + 1) : name}`;
    if (rule.match === 'shell') return !!app && executable(rule.target) === app;
    return !server && rule.target === name;
  };
  return rules.find(matches) ?? BUILT_IN_TOOL_RENDERING_RULES.find(matches);
}

const suffixes: Record<string, ToolRenderingLanguage> = {
  bash: 'bash', sh: 'bash', zsh: 'bash', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', css: 'css', go: 'go', html: 'html', java: 'java', js: 'javascript', jsx: 'javascript', mjs: 'javascript', json: 'json', md: 'markdown', ps1: 'powershell', py: 'python', rb: 'ruby', rs: 'rust', sql: 'sql', toml: 'toml', ts: 'typescript', tsx: 'tsx', xml: 'xml', yaml: 'yaml', yml: 'yaml',
};
export function languageForFile(file: string): ToolRenderingLanguage | undefined {
  const suffix = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase();
  return suffix && Object.hasOwn(suffixes, suffix) ? suffixes[suffix] : undefined;
}

export function numberedLines(raw: string, command: string) {
  if (raw.length > limit) return;
  const lines = raw.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length > lineLimit) return;
  const parsed = lines.map(line => /^ *(\d+)\t(.*)$/.exec(line));
  if (!parsed.some(Boolean) || parsed.some((match, index) => !match && lines[index].trim())) return;
  const args = simpleShellArgs(command);
  const language = args && languageForFile(args.at(-1) ?? '');
  return { numbers: parsed.map(line => line?.[1] ?? ''), source: parsed.map((line, i) => line?.[2] ?? lines[i]).join('\n'), language };
}

type SearchLine = { number?: string; text: string; matches: Array<[number, number]> };
export type SearchGroup = { path: string; lines: SearchLine[] };
function textFields(value: unknown): value is { text: string } {
  return !!value && typeof value === 'object' && 'text' in value && typeof value.text === 'string';
}
function searchPattern(command: string) {
  const args = simpleShellArgs(command)?.slice(1) ?? [];
  let insensitive = false, fixed = false, smart = false;
  let term: string | undefined, path: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { term = args[++i]; if (i + 2 === args.length) path = args[i + 1]; break; }
    if (arg === '-e' || arg === '--regexp') { term = args[++i]; if (i + 2 === args.length) path = args[i + 1]; break; }
    if (arg === '-i' || arg === '--ignore-case') insensitive = true;
    else if (arg === '-S' || arg === '--smart-case') smart = true;
    else if (arg === '-F' || arg === '--fixed-strings') fixed = true;
    else if (/^-[niFNSwHs]+$/.test(arg)) { insensitive ||= arg.includes('i'); fixed ||= arg.includes('F'); smart ||= arg.includes('S'); }
    else if (['--heading', '--no-heading', '--line-number', '--no-line-number', '--with-filename', '--no-filename', '--hidden', '--column'].includes(arg)) continue;
    else if (arg.startsWith('-')) return;
    else { term = arg; if (i + 2 === args.length) path = args[i + 1]; break; }
  }
  return term && /^[\x20-\x7e]{1,100}$/.test(term) && (fixed || !/[\\.^$`*+?()[\]{}|]/.test(term))
    ? { term, path: path && /\.[\w-]+$/.test(path) ? path : undefined, insensitive: insensitive || smart && term === term.toLowerCase(), word: args.includes('-w') || args.some(arg => /^-[niFNSwHs]+$/.test(arg) && arg.includes('w')) } : undefined;
}

export function searchGroups(raw: string, command: string): SearchGroup[] | undefined {
  if (raw.length > limit) return;
  const lines = raw.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length > lineLimit) return;
  const groups = new Map<string, SearchLine[]>();
  const add = (path: string, line: SearchLine) => {
    if (!groups.has(path)) groups.set(path, []);
    groups.get(path)!.push(line);
  };
  if (lines[0]?.startsWith('{')) {
    const decoder = new TextDecoder('utf-8', { fatal: true }), encoder = new TextEncoder();
    for (const line of lines) {
      let item;
      try { item = JSON.parse(line); } catch { return; }
      if (item?.type === 'begin' || item?.type === 'end' || item?.type === 'summary') continue;
      const data = item?.data;
      if (!['match', 'context'].includes(item?.type) || !textFields(data?.path) || !textFields(data?.lines)) return;
      const text = data.lines.text.replace(/\r?\n$/, '');
      const bytes = encoder.encode(text);
      const matches: SearchLine['matches'] = [];
      let prev = 0;
      if (Array.isArray(data.submatches)) for (const match of data.submatches) {
        const { start, end } = match ?? {};
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < prev || start >= end || end > bytes.length) return;
        try { matches.push([decoder.decode(bytes.subarray(0, start)).length, decoder.decode(bytes.subarray(0, end)).length]); }
        catch { return; }
        prev = end;
      }
      add(data.path.text, { text, matches, number: Number.isSafeInteger(data.line_number) ? String(data.line_number) : undefined });
    }
  } else {
    const pattern = searchPattern(command);
    const args = simpleShellArgs(command)?.slice(1) ?? [];
    const hasColumn = args.includes('--column') || args.includes('--vimgrep');
    const fullLine = hasColumn ? /^((?:[a-z]:[\\/])?[^:]+):(\d+):\d+:(.*)$/i : /^((?:[a-z]:[\\/])?[^:]+):(\d+):(.*)$/i;
    const shortLine = hasColumn ? /^(\d+):\d+:(.*)$/ : /^(\d+):(.*)$/;
    let heading = '';
    for (const line of lines) {
      if (!line) { heading = ''; continue; }
      if (/\x1b/.test(line)) return;
      const full = fullLine.exec(line);
      const short = shortLine.exec(line);
      const pathOnly = /^((?:[a-z]:[\\/])?[^:]+[/\\.][^:]*):(.*)$/i.exec(line);
      const explicitFile = !!pattern?.path && !full && !short && !pathOnly;
      const body = full?.[3] ?? short?.[2] ?? pathOnly?.[2] ?? (explicitFile ? line : undefined);
      if (body === undefined) {
        if (!heading && /[/\\.]/.test(line) && !line.includes(': ')) { heading = line; continue; }
        return;
      }
      const matches: SearchLine['matches'] = [];
      if (pattern) {
        const needle = pattern.insensitive ? pattern.term.toLowerCase() : pattern.term;
        // ASCII case fold preserves offsets when the line contains Unicode.
        const hay = pattern.insensitive ? body.replace(/[A-Z]/g, char => char.toLowerCase()) : body;
        for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
          if (!pattern.word || !/[\p{L}\p{N}_]/u.test(body[i - 1] ?? '') && !/[\p{L}\p{N}_]/u.test(body[i + needle.length] ?? '')) matches.push([i, i + needle.length]);
        }
      }
      if (explicitFile && !matches.length) return;
      add(full?.[1] ?? pathOnly?.[1] ?? (heading || pattern?.path || 'Matches'), { text: body, matches, number: full?.[2] ?? short?.[1] });
    }
  }
  return groups.size ? Array.from(groups, ([path, groupLines]) => ({ path, lines: groupLines })) : undefined;
}

export type StyledSourcePart = { text: string; color?: string };
// Partition tokens at match boundaries without changing text or fragmenting
// a single hit into several separate marks.
export function splitMatchedTokens(text: string, tokens: readonly StyledSourcePart[] | undefined, matches: ReadonlyArray<readonly [number, number]>) {
  const pieces = tokens ?? [{ text }];
  const groups: Array<{ matched: boolean; pieces: StyledSourcePart[] }> = [];
  let offset = 0, tokenIndex = 0, tokenOffset = 0;
  const take = (end: number, matched: boolean) => {
    if (offset === end) return;
    const group: StyledSourcePart[] = [];
    while (offset < end && tokenIndex < pieces.length) {
      const token = pieces[tokenIndex];
      const length = Math.min(token.text.length - tokenOffset, end - offset);
      if (length) group.push({ text: token.text.slice(tokenOffset, tokenOffset + length), color: token.color });
      offset += length;
      tokenOffset += length;
      if (tokenOffset >= token.text.length) { tokenIndex++; tokenOffset = 0; }
    }
    if (offset < end) { group.push({ text: text.slice(offset, end) }); offset = end; }
    groups.push({ matched, pieces: group });
  };
  for (const [start, end] of matches) { take(start, false); take(end, true); }
  take(text.length, false);
  return groups;
}
