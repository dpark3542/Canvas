import type { Workspace } from '@astral-sh/ruff-wasm-web';

// Match the code highlighter's size limit. Very large or invalid source is
// still displayed, unchanged. Formatting is never an execution step.
const maxSourceLength = 32_000;

export function formatPythonSource(source: string, formatter: Pick<Workspace, 'format'>): string {
  if (!source || source.length > maxSourceLength) return source;
  try {
    const formatted = formatter.format(source);
    // Ruff normally adds a final newline for a file. A command's literal
    // argument need not have one, so avoid adding an empty display row.
    return !source.endsWith('\n') && formatted.endsWith('\n') ? formatted.replace(/\r?\n$/, '') : formatted;
  } catch {
    return source;
  }
}

let formatterPromise: Promise<Workspace> | undefined;

function loadFormatter(): Promise<Workspace> {
  // Ship the formatter with Canvas but don't load the WASM while opening a
  // chat, rendering tool rows or viewing any other kind of command.
  formatterPromise ??= Promise.all([
    import('@astral-sh/ruff-wasm-web'),
    import('@astral-sh/ruff-wasm-web/ruff_wasm_bg.wasm?url'),
  ]).then(async ([ruff, asset]) => {
    await ruff.default({ module_or_path: asset.default });
    return new ruff.Workspace({ format: { 'quote-style': 'preserve' } }, ruff.PositionEncoding.Utf16);
  }).catch(error => {
    formatterPromise = undefined;
    throw error;
  });
  return formatterPromise;
}

export async function prettyPython(source: string): Promise<string> {
  if (!source || source.length > maxSourceLength) return source;
  try {
    return formatPythonSource(source, await loadFormatter());
  } catch {
    return source;
  }
}
