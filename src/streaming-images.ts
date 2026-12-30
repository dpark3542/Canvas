import type { Root, PhrasingContent, Text } from 'mdast';
import type { VFile } from 'vfile';

const pending = 'streamdown:incomplete-image';

function escaped(source: string, index: number) {
  let count = 0;
  while (index > 0 && source[--index] === '\\') count++;
  return count % 2 === 1;
}

// The Markdown parser already recognizes complete images (including nested
// destination parentheses, titles, and reference-style images). Only repair
// an unfinished inline image that it left as text at the end of a block.
function unfinishedAlt(source: string, start: number): string | undefined {
  let depth = 1, end = start + 2;
  for (; end < source.length; end++) {
    if (escaped(source, end)) continue;
    if (source[end] === '[') depth++;
    if (source[end] === ']' && --depth === 0) break;
  }
  const alt = source.slice(start + 2, end);
  if (end === source.length || !source.slice(end + 1).trim()) return alt;
  if (source[end + 1] !== '(') return;
  // An inner ')' is not the outer closing delimiter. Angle destinations
  // and quoted titles may also contain literal parentheses.
  let angle = false, quote = '', parens = 1;
  for (let i = end + 2; i < source.length; i++) {
    if (escaped(source, i)) continue;
    const char = source[i];
    if (angle) { if (char === '>') angle = false; continue; }
    if (quote) { if (char === quote) quote = ''; continue; }
    if (char === '<' && !source.slice(end + 2, i).trim()) { angle = true; continue; }
    if ((char === '"' || char === "'") && /\s/.test(source[i - 1])) { quote = char; continue; }
    if (char === '(') parens++;
    if (char === ')' && --parens === 0) return;
  }
  return alt;
}

// Streamdown's remend handles the usual unfinished URL, but leaves a bare
// closed alt label and some URLs with nested parentheses as raw Markdown.
// Work on actual parsed text rather than searching code fences or math.
export function remarkPendingImages() {
  return (tree: Root, file: VFile) => {
    const source = String(file);
    function visit(node: Root | Root['children'][number] | PhrasingContent) {
      if (!('children' in node)) return;
      if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell') {
        const children = node.children;
        const end = node.position?.end.offset;
        if (end === undefined || source.slice(end).trim()) return;
        for (let i = children.length - 1; i >= 0; i--) {
          const child = children[i];
          if (child.type === 'image' || child.type === 'imageReference') break;
          if (child.type !== 'text') continue;
          const start = child.position?.start.offset, stop = child.position?.end.offset;
          if (start === undefined || stop === undefined) continue;
          for (let at = source.lastIndexOf('![', stop - 2); at >= start; at = source.lastIndexOf('![', at - 1)) {
            if (escaped(source, at)) { if (at === 0) break; continue; }
            const alt = unfinishedAlt(source.slice(0, end), at);
            if (alt !== undefined) {
              // Keep the preceding parsed text (including decoded escapes
              // and entities); only the trailing image syntax is replaced.
              const opener = child.value.lastIndexOf('![');
              if (opener < 0) break;
              const before: Text[] = opener > 0 ? [{ ...child, value: child.value.slice(0, opener) }] : [];
              children.splice(i, children.length - i, ...before, { type: 'image', url: pending, alt });
              return;
            }
            if (at === 0) break;
          }
        }
        return;
      }
      for (const child of node.children) visit(child as Root['children'][number] | PhrasingContent);
    }
    visit(tree);
  };
}
