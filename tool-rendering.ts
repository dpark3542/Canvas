export const TOOL_RENDERING_MATCHES = ['shell', 'native', 'mcp'] as const;
export const TOOL_RENDERING_INPUTS = ['auto', 'text', 'json', 'python', 'javascript'] as const;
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

/** Classify a literal compiler invocation, not a language substring. */
export function compilerLanguage(args: readonly string[] | undefined): 'rust' | 'cpp' | undefined {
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

/** Local image path, not a URL, executable, or unrestricted browser resource. */
export function isToolIconPath(value: unknown): boolean {
  return typeof value === 'string' && value.length <= 4096 && !/[\p{Cc}]/u.test(value) &&
    !/^[\\/]{2}/.test(value) && !value.replace(/^[a-z]:(?=[\\/])/i, '').includes(':') &&
    /\.(?:svg|png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(value);
}
