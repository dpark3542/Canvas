export const TOOL_RENDERING_MATCHES = ['shell', 'native', 'mcp'] as const;
export const TOOL_RENDERING_INPUTS = ['auto', 'text', 'json', 'python'] as const;
export const TOOL_RENDERING_OUTPUTS = ['auto', 'text', 'json', 'code', 'numbered-lines', 'search-results', 'git-status', 'git-diff'] as const;
export const TOOL_RENDERING_ICONS = ['terminal', 'git', 'python', 'node', 'npm', 'rust', 'cpp', 'sleep', 'file', 'search', 'folder', 'edit', 'tool', 'code', 'table', 'diagram', 'mcp', 'clock'] as const;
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

export type ToolRenderingRule = {
  id: string;
  match: ToolRenderingMatch;
  target: string;
  icon?: string;
  headline?: string;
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

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const isChoice = <T extends string>(options: readonly T[], value: unknown): value is T => typeof value === 'string' && (options as readonly string[]).includes(value);

export function validateToolRenderingRules(value: unknown): ToolRenderingRule[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid tool rendering rules');
  const ids = new Set<string>(), targets = new Set<string>();
  return value.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid tool rendering rule');
    const { id, match, target, icon, headline, input, output, language } = row as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) || ids.has(id)) throw new Error('Invalid or duplicate rule ID');
    if (!isChoice(TOOL_RENDERING_MATCHES, match) || typeof target !== 'string' || target.length > 160) throw new Error('Invalid tool match');
    const name = '[a-zA-Z0-9_][a-zA-Z0-9_.:-]*';
    const shellName = '[a-zA-Z0-9_][a-zA-Z0-9_.:+-]*';
    if (!(new RegExp(match === 'mcp' ? `^${name}/${name}$` : match === 'shell' ? `^${shellName}$` : `^${name}$`)).test(target)) throw new Error(match === 'mcp' ? 'Use server/tool for the MCP match' : 'Use an exact tool or executable name');
    const targetKey = match + ':' + (match === 'shell' ? target.toLowerCase().replace(/\.exe$/, '') : target);
    if (targets.has(targetKey)) throw new Error('Duplicate tool match');
    if (icon !== undefined && (typeof icon !== 'string' || !(isChoice(TOOL_RENDERING_ICONS, icon) || icon.length <= 32 && /^(?=.*\p{Emoji_Presentation}|.*\p{Extended_Pictographic}|.*\u20e3)[\p{Emoji}\p{Emoji_Component}\p{Extended_Pictographic}]+$/u.test(icon) && [...segmenter.segment(icon)].length === 1))) throw new Error('Use a named icon or one emoji');
    if (headline !== undefined && (typeof headline !== 'string' || !headline.trim() || headline.length > 160 || /[\p{Cc}\p{Cf}]/u.test(headline) || /[{}]/.test(headline.replace(/\{(?:name|command|target|phase)\}/g, '')))) throw new Error('Invalid headline template');
    if ((input !== undefined && !isChoice(TOOL_RENDERING_INPUTS, input)) || (output !== undefined && !isChoice(TOOL_RENDERING_OUTPUTS, output)) || (language !== undefined && !isChoice(TOOL_RENDERING_LANGUAGES, language))) throw new Error('Invalid tool renderer');
    ids.add(id);
    targets.add(targetKey);
    return { id, match, target, icon, headline, input, output, language } as ToolRenderingRule;
  });
}
