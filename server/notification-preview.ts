/** Make a bounded, single-line notification from assistant Markdown. */
export function notificationPreview(markdown: string): string | undefined {
  const text = markdown.slice(0, 8192)
    .replace(/^ {0,3}(`{3,}|~{3,})[^\r\n]*(?:\r?\n|$)[\s\S]*?(?:^ {0,3}\1[\t ]*$|(?![\s\S]))/gm, ' ')
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\s]|\([^)]*\))+(?:\s+"[^"]*")?\)/g, '$1')
    .replace(/<\/?[A-Za-z][^<>]*>/g, ' ')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-+*])\s+/gm, '')
    .replace(/(\*{1,3}|_{2,3}|~~|`+)(\S(?:[^\n]*?\S)?)\1/g, '$2')
    .replace(/(?<![\w_])_(\S[^_\n]*?)_(?![\w_])/g, '$1')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  const chars = Array.from(text);
  return chars.length > 180 ? chars.slice(0, 179).join('').trimEnd() + '…' : text;
}
