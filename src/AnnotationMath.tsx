import { Fragment, memo } from 'react';
import katex from 'katex';

function escaped(text: string, index: number) {
  let previous = index - 1;
  while (previous >= 0 && text[previous] === '\\') previous--;
  return (index - previous - 1) % 2 === 1;
}

// Annotation cards contain buttons. Use only phrasing elements here rather
// than putting the block Markdown renderer or interactive links inside them.
export const AnnotationMath = memo(function AnnotationMath({ text }: { text: string }) {
  const pieces = [];
  let plain = 0;
  for (let index = 0; index < text.length;) {
    if (text[index] === '`' && !escaped(text, index)) {
      const code = text.slice(index).match(/^`+/)![0];
      const end = text.indexOf(code, index + code.length);
      if (end >= 0) { index = end + code.length; continue; }
      index += code.length; continue;
    }
    const delimiter = text.startsWith('\\[', index) ? ['\\[', '\\]', true] as const
      : text.startsWith('\\(', index) ? ['\\(', '\\)', false] as const
        : text[index - 1] === '$' ? undefined
          : text.startsWith('$$', index) ? ['$$', '$$', true] as const
            : text[index] === '$' && /[^\s$]/.test(text[index + 1] ?? '') ? ['$', '$', false] as const : undefined;
    if (!delimiter || escaped(text, index)) { index++; continue; }
    const [open, close, display] = delimiter;
    let end = index + open.length;
    while (end < text.length && (display || text[end] !== '\n')) {
      if (!escaped(text, end) && text.startsWith(close, end) &&
          (close !== '$' || (text[end - 1] !== '$' && !/\s/.test(text[end - 1] ?? '') && text[end + 1] !== '$' && !/\d/.test(text[end + 1] ?? '')))) break;
      end++;
    }
    const raw = text.slice(index + open.length, end).trim();
    if (!raw || !text.startsWith(close, end)) { index += open.length; continue; }
    try {
      const html = katex.renderToString(raw, { displayMode: display, throwOnError: true, trust: false, strict: 'ignore', maxExpand: 500, maxSize: 24 });
      pieces.push(<Fragment key={index}>{text.slice(plain, index)}<span className={display ? 'annotation-math-display' : undefined} dangerouslySetInnerHTML={{ __html: html }} /></Fragment>);
      plain = end + close.length;
    } catch { /* Invalid TeX remains literal. */ }
    index = end + close.length;
  }
  return <>{pieces}{text.slice(plain)}</>;
});
