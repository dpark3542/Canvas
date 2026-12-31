let owner: HTMLElement | undefined;

// Paint matches without changing the syntax-highlighted DOM or native selection.
export function watchCodeOccurrences(box: HTMLElement) {
  if (!('highlights' in CSS) || typeof Highlight === 'undefined') return () => {};
  const update = () => {
    const selection = window.getSelection();
    const body = box.querySelector('[data-streamdown="code-block-body"] code');
    if (!selection || selection.rangeCount !== 1 || !body || !body.contains(selection.anchorNode) || !body.contains(selection.focusNode)) {
      if (owner === box) { CSS.highlights.delete('canvas-code-occurrences'); owner = undefined; }
      return;
    }
    owner = box;
    const word = selection.toString();
    const highlights = new Highlight();
    if (/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(word) && word.length <= 200) {
      const selected = selection.getRangeAt(0);
      for (const line of body.querySelectorAll(':scope > span')) {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        const nodes: { node: Text; start: number; end: number }[] = [];
        let text = '', node: Node | null;
        while ((node = walker.nextNode())) {
          const value = node.textContent ?? '';
          nodes.push({ node: node as Text, start: text.length, end: text.length + value.length });
          text += value;
        }
        for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + word.length)) {
          if ((at && /[\p{L}\p{N}_$]/u.test(text[at - 1])) || /[\p{L}\p{N}_$]/u.test(text[at + word.length] ?? '')) continue;
          const first = nodes.find(n => n.start <= at && n.end > at);
          const last = nodes.find(n => n.start < at + word.length && n.end >= at + word.length);
          if (!first || !last) continue;
          const range = document.createRange();
          range.setStart(first.node, at - first.start); range.setEnd(last.node, at + word.length - last.start);
          if (range.compareBoundaryPoints(Range.START_TO_START, selected) !== 0 || range.compareBoundaryPoints(Range.END_TO_END, selected) !== 0) highlights.add(range);
        }
      }
    }
    CSS.highlights.set('canvas-code-occurrences', highlights);
  };
  document.addEventListener('selectionchange', update);
  return () => { document.removeEventListener('selectionchange', update); if (owner === box) { CSS.highlights.delete('canvas-code-occurrences'); owner = undefined; } };
}
