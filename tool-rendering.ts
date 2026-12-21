export const TOOL_RENDERING_MATCHES = ['shell', 'native', 'mcp'] as const;
export const TOOL_RENDERING_INPUTS = ['auto', 'text', 'json', 'python'] as const;
export const TOOL_RENDERING_OUTPUTS = ['auto', 'text', 'json', 'code', 'numbered-lines', 'search-results', 'git-status', 'git-diff'] as const;
export const TOOL_RENDERING_ICONS = ['terminal', 'git', 'python', 'node', 'npm', 'sleep', 'file', 'search', 'folder', 'edit', 'tool', 'code', 'table', 'diagram', 'mcp', 'clock'] as const;
export const TOOL_RENDERING_LANGUAGES = ['bash', 'c', 'cpp', 'css', 'go', 'html', 'java', 'javascript', 'json', 'markdown', 'powershell', 'python', 'ruby', 'rust', 'sql', 'text', 'toml', 'tsx', 'typescript', 'xml', 'yaml'] as const;

export type ToolRenderingMatch = typeof TOOL_RENDERING_MATCHES[number];
export type ToolRenderingInput = typeof TOOL_RENDERING_INPUTS[number];
export type ToolRenderingOutput = typeof TOOL_RENDERING_OUTPUTS[number];
export type ToolRenderingLanguage = typeof TOOL_RENDERING_LANGUAGES[number];
export type ToolRenderingIcon = typeof TOOL_RENDERING_ICONS[number];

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
    if (!(new RegExp(match === 'mcp' ? `^${name}/${name}$` : `^${name}$`)).test(target)) throw new Error(match === 'mcp' ? 'Use server/tool for the MCP match' : 'Use an exact tool or executable name');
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
