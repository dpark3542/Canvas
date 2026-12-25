export const TOOL_RENDERING_MATCHES = ['shell', 'native', 'mcp'] as const;
export const TOOL_RENDERING_INPUTS = ['auto', 'text', 'json', 'python'] as const;
export const TOOL_RENDERING_OUTPUTS = ['auto', 'text', 'json', 'code', 'numbered-lines', 'search-results', 'git-status', 'git-diff'] as const;
export const TOOL_RENDERING_ICONS = ['terminal', 'git', 'python', 'node', 'npm', 'rust', 'cpp', 'java', 'sqlite', 'sleep', 'file', 'search', 'folder', 'edit', 'tool', 'code', 'table', 'diagram', 'mcp', 'clock'] as const;
export const TOOL_RENDERING_LANGUAGES = ['bash', 'c', 'cpp', 'css', 'go', 'html', 'java', 'javascript', 'json', 'markdown', 'powershell', 'python', 'ruby', 'rust', 'sql', 'text', 'toml', 'tsx', 'typescript', 'xml', 'yaml'] as const;

export type ToolRenderingMatch = typeof TOOL_RENDERING_MATCHES[number];
export type ToolRenderingInput = typeof TOOL_RENDERING_INPUTS[number];
export type ToolRenderingOutput = typeof TOOL_RENDERING_OUTPUTS[number];
export type ToolRenderingLanguage = typeof TOOL_RENDERING_LANGUAGES[number];
export type ToolRenderingIcon = typeof TOOL_RENDERING_ICONS[number];

export const shellExecutableName = (name: string) => name.split(/[\\/]/).at(-1)?.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '') ?? '';
const rustExecutable = /^(?:rustc|cargo|rustfmt|rustup|rustdoc|rust-analyzer|clippy-driver|cargo-clippy|cargo-fmt|cargo-miri)$/;
const cppDriver = /^(?:[\w.]+-(?:[\w.]+-)+)?(?:g\+\+|clang\+\+|c\+\+)(?:-\d+(?:\.\d+)*)?$|^(?:cl|clang-cl)(?:-\d+(?:\.\d+)*)?$/;
const mixedDriver = /^(?:[\w.]+-(?:[\w.]+-)+)?(?:gcc|clang|cc)(?:-\d+(?:\.\d+)*)?$/;

/** Icons identify a literal executable, not an occurrence of a language in a command. */
export function compilerToolIcon(args: readonly string[] | undefined): 'rust' | 'cpp' | undefined {
  const first = shellExecutableName(args?.[0] ?? '');
  if (rustExecutable.test(first)) return 'rust';
  if (!cppDriver.test(first) && !mixedDriver.test(first)) return;
  const options = args?.slice(1) ?? [];
  // Explicit C mode is not a C++ command; mixed drivers need positive
  // evidence such as a C++ input or language flag.
  if (options.some((arg, index) => arg === '-xc' || arg === '-x' && options[index + 1] === 'c' || /^\/(?:TC|Tc.*)$/.test(arg))) return;
  const explicitCpp = options.some((arg, index) => /\.(?:cpp|cxx|cc|c\+\+|CPP|C)$/.test(arg) && !arg.startsWith('-') &&
    !['-o', '-I', '-L', '-include', '-isystem', '-iquote', '-MF', '-MT', '-MQ'].includes(options[index - 1]) ||
    arg === '-xc++' || arg === '-x' && /^c\+\+(?:-header)?$/.test(options[index + 1] ?? '') ||
    /^-std=(?:c|gnu)\+\+/.test(arg) || /^\/(?:TP|Tp.*|std:c\+\+.*)$/.test(arg));
  if (explicitCpp || cppDriver.test(first) && (!/^(?:cl|clang-cl)(?:-\d+(?:\.\d+)*)?$/.test(first) || !options.some(arg => /\.c$/.test(arg)))) return 'cpp';
}
export function isBuiltinCompilerExecutable(name: string) {
  const first = shellExecutableName(name);
  return rustExecutable.test(first) || cppDriver.test(first) || mixedDriver.test(first);
}

type HeadlineScalar = string | number | boolean | null;
export type HeadlineCondition = HeadlineScalar | { contains: string } | { startsWith: string } | { endsWith: string } | { exists: boolean };
export type HeadlineVariant = { when: Record<string, HeadlineCondition>; text: string };

export type ToolRenderingRule = {
  id: string;
  match: ToolRenderingMatch;
  target: string;
  icon?: string;
  /** Server-computed local icon revision; never persisted in rule JSON. */
  iconVersion?: string;
  headline?: string;
  headlines?: HeadlineVariant[];
  input?: ToolRenderingInput;
  output?: ToolRenderingOutput;
  language?: ToolRenderingLanguage;
};

export const BUILT_IN_TOOL_RENDERING_RULES: readonly ToolRenderingRule[] = [
  { id: 'builtin-nl', match: 'shell', target: 'nl', output: 'numbered-lines' },
  { id: 'builtin-grep', match: 'shell', target: 'grep', output: 'search-results' },
  { id: 'builtin-rg', match: 'shell', target: 'rg', output: 'search-results' },
  { id: 'builtin-jq', match: 'shell', target: 'jq', output: 'json' },
];

// Headline-only rules share the same template engine as custom JSON files.
// Their selectors are applied to one parsed invocation, never a command chain.
type BuiltinShellHeadlineRule = ToolRenderingRule & { phases?: { working: string; complete: string; error: string; incomplete: string } };
const compilerPhases = { working: 'Compiling', complete: 'Compiled', error: 'Compilation failed:', incomplete: 'Compilation not completed:' };
export const BUILT_IN_SHELL_HEADLINES: Record<'python' | 'cargo' | 'npm' | 'node' | 'rustc' | 'cpp' | 'java' | 'javac' | 'jshell' | 'sqlite', BuiltinShellHeadlineRule> = {
  python: { id: 'builtin-headline-python', match: 'shell', target: 'python', headline: '{phase} Python', headlines: [
    { when: { pythonModule: { exists: true } }, text: '{phase} Python module {args.pythonModule}' },
    { when: { pythonScript: { exists: true } }, text: '{phase} Python script {args.pythonScript}' },
  ] },
  sqlite: { id: 'builtin-headline-sqlite', match: 'shell', target: 'sqlite3', headline: '{phase} SQLite', headlines: [
    { when: { sqliteDatabase: { exists: true } }, text: '{phase} SQLite on {args.sqliteDatabase}' },
  ] },
  cargo: { id: 'builtin-headline-cargo', match: 'shell', target: 'cargo', headlines: [
    { when: { 'argv.1': 'test' }, text: '{phase} Rust tests' },
    { when: { 'argv.1': 'build' }, text: '{phase} Rust build' },
    { when: { 'argv.1': 'check' }, text: '{phase} Rust checks' },
    { when: { 'argv.1': 'clippy' }, text: '{phase} Clippy lint checks' },
    { when: { 'argv.1': 'fmt' }, text: '{phase} Rust formatter' },
    { when: { 'argv.1': 'run' }, text: '{phase} Rust program' },
  ] },
  npm: { id: 'builtin-headline-npm', match: 'shell', target: 'npm', headlines: [
    { when: { 'argv.1': 'run', 'argv.2': { exists: true } }, text: '{phase} npm script: {args.argv.2}' },
    { when: { 'argv.1': 'ci' }, text: '{phase} npm clean install' },
    { when: { 'argv.1': 'install' }, text: '{phase} npm dependency install' },
  ] },
  node: { id: 'builtin-headline-node', match: 'shell', target: 'node', headlines: [
    { when: { 'argv.1': '-e', 'argv.2': { exists: true } }, text: '{phase} JavaScript' },
    { when: { 'argv.1': '--eval', 'argv.2': { exists: true } }, text: '{phase} JavaScript' },
    { when: { 'argv.1': { endsWith: '.js' } }, text: '{phase} Node.js script {args.argv.1}' },
    { when: { 'argv.1': { endsWith: '.mjs' } }, text: '{phase} Node.js script {args.argv.1}' },
    { when: { 'argv.1': { endsWith: '.cjs' } }, text: '{phase} Node.js script {args.argv.1}' },
  ] },
  java: { id: 'builtin-headline-java', match: 'shell', target: 'java', headline: '{phase} {args.javaTarget}' },
  javac: { id: 'builtin-headline-javac', match: 'shell', target: 'javac', phases: compilerPhases, headline: '{phase} {args.javaTarget}' },
  jshell: { id: 'builtin-headline-jshell', match: 'shell', target: 'jshell', headlines: [
    { when: { 'argv.1': { endsWith: '.jsh' } }, text: '{phase} JShell script {args.argv.1}' },
  ] },
  rustc: { id: 'builtin-headline-rustc', match: 'shell', target: 'rustc', phases: compilerPhases, headlines: [
    { when: { 'argv.1': { endsWith: '.rs' } }, text: '{phase} {args.argv.1}' },
  ] },
  cpp: { id: 'builtin-headline-cpp', match: 'shell', target: 'g++', phases: compilerPhases, headlines: [
    { when: { 'argv.1': { endsWith: '.cpp' } }, text: '{phase} {args.argv.1}' },
    { when: { 'argv.1': { endsWith: '.cc' } }, text: '{phase} {args.argv.1}' },
    { when: { 'argv.1': { endsWith: '.cxx' } }, text: '{phase} {args.argv.1}' },
  ] },
};

/** Local image path, not a URL, executable, or unrestricted browser resource. */
export function isToolIconPath(value: unknown): boolean {
  return typeof value === 'string' && value.length <= 4096 && !/[\p{Cc}]/u.test(value) &&
    !/^[\\/]{2}/.test(value) && !value.replace(/^[a-z]:(?=[\\/])/i, '').includes(':') &&
    /\.(?:svg|png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(value);
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const isChoice = <T extends string>(options: readonly T[], value: unknown): value is T => typeof value === 'string' && (options as readonly string[]).includes(value);

const reservedPath = new Set(['__proto__', 'prototype', 'constructor']);
const validArgumentPath = (path: string) => path.length <= 160 && /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+){0,7}$/.test(path) &&
  path.split('.').every(part => !reservedPath.has(part));
const headlineFields = new Set(['name', 'command', 'target', 'phase']);
const validHeadlineField = (field: string) => headlineFields.has(field) ||
  field.startsWith('args.') && validArgumentPath(field.slice(5));

function headlineTemplate(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 160 || /[\p{Cc}\p{Cf}]/u.test(value) ||
      /[{}]/.test(value.replace(/\{([^{}]+)\}/g, (whole, field: string) => validHeadlineField(field) ? '' : whole))) {
    throw new Error('Invalid headline template');
  }
  return value;
}

function headlineCondition(value: unknown): HeadlineCondition {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) ||
      typeof value === 'string' && value.length <= 512) return value as HeadlineScalar;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length === 1) {
      const [[operator, operand]] = entries;
      if (operator === 'exists' && typeof operand === 'boolean') return { exists: operand };
      if (['contains', 'startsWith', 'endsWith'].includes(operator) && typeof operand === 'string' && operand.length <= 512) {
        return { [operator]: operand } as HeadlineCondition;
      }
    }
  }
  throw new Error('Invalid headline condition');
}

function headlineVariants(value: unknown): HeadlineVariant[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || !value.length || value.length > 16) throw new Error('Invalid headline variants');
  return value.map(variant => {
    if (!variant || typeof variant !== 'object' || Array.isArray(variant) || !variant.when ||
        typeof variant.when !== 'object' || Array.isArray(variant.when)) throw new Error('Invalid headline variant');
    const entries = Object.entries(variant.when);
    if (!entries.length || entries.length > 8 || entries.some(([path]) => !validArgumentPath(path))) throw new Error('Invalid headline argument path');
    return { when: Object.fromEntries(entries.map(([path, condition]) => [path, headlineCondition(condition)])), text: headlineTemplate(variant.text) };
  });
}

// Traverse only actual JSON input fields. Missing data stays missing during
// streaming; never traverse prototypes or execute a template expression.
function argumentAt(args: unknown, path: string): unknown {
  if (!validArgumentPath(path)) return;
  let current = args;
  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object') return;
    const property = Object.getOwnPropertyDescriptor(current, part);
    if (!property || !Object.hasOwn(property, 'value')) return;
    current = property.value;
  }
  return current;
}

function conditionMatches(value: unknown, condition: HeadlineCondition) {
  if (condition === null || typeof condition !== 'object') return value === condition;
  if ('exists' in condition) return (value !== undefined) === condition.exists;
  if (typeof value !== 'string') return false;
  if ('contains' in condition) return value.includes(condition.contains);
  if ('startsWith' in condition) return value.startsWith(condition.startsWith);
  return value.endsWith(condition.endsWith);
}

function headlineValue(value: unknown): string | undefined {
  if (value === null) return 'null';
  if (typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean') return String(value);
  if (typeof value !== 'string') return;
  const prefix = value.slice(0, 512).replace(/[\uD800-\uDBFF]$/, '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ');
  return prefix + (value.length > 512 ? '…' : '');
}

export function renderToolHeadline(rule: ToolRenderingRule, args: unknown, fields: Record<string, string>): string | undefined {
  const render = (template: string | undefined) => {
    if (!template) return;
    let missing = false;
    const text = template.replace(/\{([^{}]+)\}/g, (_, field: string) => {
      const value = headlineFields.has(field) ? fields[field] : field.startsWith('args.') ? headlineValue(argumentAt(args, field.slice(5))) : undefined;
      if (value === undefined) missing = true;
      return value ?? '';
    }).trim();
    return !missing && text ? text : undefined;
  };
  const variant = rule.headlines?.find(({ when }) => Object.entries(when).every(([path, condition]) =>
    conditionMatches(argumentAt(args, path), condition)));
  // A matching variant without an available argument falls back to the
  // ordinary template, then to the native headline rather than inventing text.
  return render(variant?.text) ?? render(rule.headline);
}

export function validateToolRenderingRules(value: unknown): ToolRenderingRule[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid tool rendering rules');
  const ids = new Set<string>(), targets = new Set<string>();
  return value.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid tool rendering rule');
    const { id, match, target, icon, headline, headlines, input, output, language } = row as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) || ids.has(id)) throw new Error('Invalid or duplicate rule ID');
    if (!isChoice(TOOL_RENDERING_MATCHES, match) || typeof target !== 'string' || target.length > 160) throw new Error('Invalid tool match');
    const name = '[a-zA-Z0-9_][a-zA-Z0-9_.:-]*';
    const shellName = '[a-zA-Z0-9_][a-zA-Z0-9_.:+-]*';
    if (!(new RegExp(match === 'mcp' ? `^${name}/${name}$` : match === 'shell' ? `^${shellName}$` : `^${name}$`)).test(target)) throw new Error(match === 'mcp' ? 'Use server/tool for the MCP match' : 'Use an exact tool or executable name');
    const targetKey = match + ':' + (match === 'shell' ? target.toLowerCase().replace(/\.exe$/, '') : target);
    if (targets.has(targetKey)) throw new Error('Duplicate tool match');
    if (icon !== undefined && (typeof icon !== 'string' || !(isChoice(TOOL_RENDERING_ICONS, icon) || isToolIconPath(icon) || icon.length <= 32 && /^(?=.*\p{Emoji_Presentation}|.*\p{Extended_Pictographic}|.*\u20e3)[\p{Emoji}\p{Emoji_Component}\p{Extended_Pictographic}]+$/u.test(icon) && [...segmenter.segment(icon)].length === 1))) throw new Error('Use a local image path, named icon, or one emoji');
    const template = headline === undefined ? undefined : headlineTemplate(headline);
    const variants = headlineVariants(headlines);
    if ((input !== undefined && !isChoice(TOOL_RENDERING_INPUTS, input)) || (output !== undefined && !isChoice(TOOL_RENDERING_OUTPUTS, output)) || (language !== undefined && !isChoice(TOOL_RENDERING_LANGUAGES, language))) throw new Error('Invalid tool renderer');
    ids.add(id);
    targets.add(targetKey);
    return { id, match, target, icon, headline: template, headlines: variants, input, output, language } as ToolRenderingRule;
  });
}
