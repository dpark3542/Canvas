// Change JSON whitespace only: parsing and re-serializing can round large
// numbers, discard duplicate keys, and reorder numeric property names.
export function prettyToolJson(text: string): string | undefined {
  if (!/^\s*[\[{]/.test(text) || text.length > 32_000) return;
  try { JSON.parse(text); } catch { return; }
  const tokens = text.match(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|[^\s{}\[\],:]+/g) ?? [];
  let depth = 0;
  let output = '';
  const line = () => '\n' + '  '.repeat(depth);
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === '{' || token === '[') {
      output += token;
      if (tokens[index + 1] === (token === '{' ? '}' : ']')) output += tokens[++index];
      else {
        if (++depth > 80) return;
        output += line();
      }
    } else if (token === '}' || token === ']') {
      depth--;
      output += line() + token;
    } else if (token === ',') output += ',' + line();
    else output += token === ':' ? ': ' : token;
    if (output.length > 64_000) return;
  }
  return output;
}
