export type TextRange = { start: number; end: number };
type DirectedRange = TextRange & { backward: boolean };
export type SemanticContext = { paragraphs?: TextRange[]; blocks?: TextRange[] };
const contains = (outer: TextRange, inner: TextRange) => outer.start <= inner.start && outer.end >= inner.end;
const equal = (a: TextRange, b: TextRange) => a.start === b.start && a.end === b.end;
function trimRange(text: string, range: TextRange): TextRange {
  let { start, end } = range;
  while (start < end && /\s/u.test(text[start])) start++;
  while (end > start && /\s/u.test(text[end - 1])) end--;
  return { start, end };
}
export function paragraphRanges(text: string): TextRange[] {
  const ranges: TextRange[] = [];
  let start = 0;
  for (const match of text.matchAll(/\n[\t ]*\n+/g)) {
    ranges.push(trimRange(text, { start, end: match.index }));
    start = match.index + match[0].length;
  }
  ranges.push(trimRange(text, { start, end: text.length }));
  return ranges.filter(r => r.end > r.start);
}

// Offsets are UTF-16, matching DOM Range and textarea APIs. Intl handles words and
// sentences across scripts, surrogate pairs and combining marks without a regex tokenizer.
export function expandOffsets(text: string, current: TextRange, context: SemanticContext = {}): TextRange | undefined {
  if (!text.length || current.start < 0 || current.end > text.length || current.start > current.end) return;
  const paragraphs = context.paragraphs ?? paragraphRanges(text);
  const paragraph = [...paragraphs].filter(r => contains(r, current)).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0] ?? { start: 0, end: text.length };
  const source = text.slice(paragraph.start, paragraph.end);
  const candidates: TextRange[] = [];
  for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(source)) {
    if (!part.isWordLike && !/\S/u.test(part.segment)) continue;
    candidates.push({ start: paragraph.start + part.index, end: paragraph.start + part.index + part.segment.length });
  }
  for (const part of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(source)) {
    candidates.push(trimRange(text, { start: paragraph.start + part.index, end: paragraph.start + part.index + part.segment.length }));
  }
  candidates.push(...paragraphs, ...context.blocks ?? [], { start: 0, end: text.length });
  return candidates.filter(r => contains(r, current) && !equal(r, current)).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
}

const paragraphSelector = 'p,pre,li,td,th,h1,h2,h3,h4,h5,h6';
const blockSelector = '[data-markdown-block],ul,ol,blockquote,table,pre';
const ignoredSelector = 'button,input,textarea,select,script,style,svg,math,[hidden],[aria-hidden="true"],[data-selection-ignore],.katex-mathml,[data-streamdown="code-block-header"]';
type Span = { node: Text; start: number; end: number };
type DomText = { text: string; spans: Span[]; paragraphs: TextRange[]; blocks: TextRange[] };

export function domText(root: HTMLElement): DomText {
  const document = root.ownerDocument;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const spans: Span[] = [];
  let text = '', previousBlock: Element | null = null;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (!node.length || !parent || parent.closest(ignoredSelector)) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    if (!range.getClientRects().length) continue; // closed details and display:none
    const block = parent.closest(paragraphSelector);
    if (spans.length && block !== previousBlock && (block || previousBlock)) text += '\n\n';
    const start = text.length;
    text += node.data;
    spans.push({ node, start, end: text.length });
    previousBlock = block;
  }
  function ranges(selector: string): TextRange[] {
    return [...root.querySelectorAll(selector)].flatMap(element => {
      const inside = spans.filter(span => element.contains(span.node));
      return inside.length ? [{ start: inside[0].start, end: inside.at(-1)!.end }] : [];
    });
  }
  return { text, spans, paragraphs: ranges(paragraphSelector), blocks: ranges(blockSelector) };
}
export function offsetAt(spans: Span[], node: Node, offset: number): number {
  for (const span of spans) {
    if (span.node === node) return span.start + offset;
    const range = span.node.ownerDocument.createRange(); range.selectNodeContents(span.node);
    const relation = range.comparePoint(node, offset);
    if (relation < 0) return span.start;
    if (relation === 0) {
      range.setEnd(node, offset);
      return span.start + Math.min(span.node.length, range.toString().length);
    }
  }
  return spans.at(-1)?.end ?? 0;
}
export function pointAt(spans: Span[], offset: number, end: boolean): [Node, number] {
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    if (offset < span.start) {
      const previous = spans[Math.max(0, i - 1)];
      return end ? [previous.node, previous.node.length] : [span.node, 0];
    }
    if (offset <= span.end) return [span.node, offset - span.start];
  }
  const last = spans.at(-1)!;
  return [last.node, last.node.length];
}
type SelectionContext = {
  root: HTMLElement; text: string; range: DirectedRange; semantic: SemanticContext;
  apply: (range: DirectedRange) => void;
};
function capture(document: Document): SelectionContext | undefined {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement) {
    return {
      root: active, text: active.value,
      range: { start: active.selectionStart, end: active.selectionEnd, backward: active.selectionDirection === 'backward' },
      semantic: {}, apply: range => active.setSelectionRange(range.start, range.end, range.backward ? 'backward' : 'forward'),
    };
  }
  if (active instanceof HTMLInputElement || (active instanceof HTMLElement && active.isContentEditable)) return;
  const selection = document.getSelection();
  if (!selection?.rangeCount) return;
  const nativeRange = selection.getRangeAt(0);
  const element = nativeRange.commonAncestorContainer.nodeType === Node.ELEMENT_NODE ? nativeRange.commonAncestorContainer as Element : nativeRange.commonAncestorContainer.parentElement;
  const root = element?.closest<HTMLElement>('[data-message]');
  if (!root || !root.contains(nativeRange.startContainer) || !root.contains(nativeRange.endContainer)) return;
  const content = domText(root);
  if (!content.spans.length) return;
  const range = {
    start: offsetAt(content.spans, nativeRange.startContainer, nativeRange.startOffset),
    end: offsetAt(content.spans, nativeRange.endContainer, nativeRange.endOffset),
    backward: offsetAt(content.spans, selection.anchorNode!, selection.anchorOffset) > offsetAt(content.spans, selection.focusNode!, selection.focusOffset),
  };
  return {
    root, text: content.text, range, semantic: content,
    apply: target => {
      const [startNode, start] = pointAt(content.spans, target.start, false);
      const [endNode, end] = pointAt(content.spans, target.end, true);
      if (target.backward) selection.setBaseAndExtent(endNode, end, startNode, start);
      else selection.setBaseAndExtent(startNode, start, endNode, end);
    },
  };
}

export class SelectionExpansion {
  private history: DirectedRange[] = [];
  private last?: Pick<SelectionContext, 'root' | 'text' | 'range'>;

  change(direction: 'expand' | 'shrink', document: Document = window.document): boolean {
    const context = capture(document);
    if (!context) { this.history = []; this.last = undefined; return false; }
    const continuing = this.last?.root === context.root && this.last.text === context.text &&
      equal(this.last.range, context.range) && this.last.range.backward === context.range.backward;
    if (!continuing) this.history = [];
    let target: DirectedRange | undefined;
    if (direction === 'expand') {
      const next = expandOffsets(context.text, context.range, context.semantic);
      if (next) { this.history.push(context.range); target = { ...next, backward: context.range.backward }; }
    } else target = this.history.pop();
    if (target) context.apply(target);
    // Store offsets, not live Range objects: DOM updates can silently mutate live ranges.
    const applied = capture(document);
    this.last = applied ? { root: applied.root, text: applied.text, range: applied.range } : undefined;
    return true;
  }
}
