const maxSourceLength = 32_000;

// Lazy-load the bundled standalone parser and printer only for extracted
// JavaScript. Prettier parses source without executing it or loading config.
let formatterPromise: Promise<(source: string) => Promise<string>> | undefined;
function loadFormatter() {
  formatterPromise ??= Promise.all([
    import('prettier/standalone'), import('prettier/plugins/babel'), import('prettier/plugins/estree'),
  ]).then(([prettier, babel, estree]) => (source: string) => prettier.format(source, {
    parser: 'babel', plugins: [babel.default, estree.default],
  })).catch(error => {
    formatterPromise = undefined;
    throw error;
  });
  return formatterPromise;
}

export async function prettyJavaScript(source: string): Promise<string> {
  if (!source || source.length > maxSourceLength) return source;
  try {
    const format = await loadFormatter();
    const formatted = await format(source);
    return !source.endsWith('\n') && formatted.endsWith('\n') ? formatted.replace(/\r?\n$/, '') : formatted;
  } catch {
    return source;
  }
}
