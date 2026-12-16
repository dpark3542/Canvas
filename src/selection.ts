export type TextRange = { start: number; end: number };
type DirectedRange = TextRange & { backward: boolean };
export type SemanticContext = { paragraphs?: TextRange[]; blocks?: TextRange[]; structures?: TextRange[] };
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

// Balanced groups supplement prose segmentation; this is not a source parser.
function expressionRanges(text: string, base: number): TextRange[] {
  const result: TextRange[] = [];
  const delimiters: Record<string, string> = { '(': ')', '[': ']', '{': '}', '⟨': '⟩', '⌊': '⌋', '⌈': '⌉' };
  const stack: { at: number; end: string; head?: number; commas: number[] }[] = [];
  const add = (start: number, end: number) => {
    const range = trimRange(text, { start, end });
    if (range.end > range.start) result.push({ start: base + range.start, end: base + range.end });
  };
  let previous: { start: number; end: number; callable: boolean } | undefined;
  for (const match of text.matchAll(/"(?:[^"\\\n]|\\.)*"|(?<![\p{L}\p{N}])'(?:[^'\\\n]|\\.)*'|[$_\p{L}][$_\p{L}\p{N}\p{M}]*|[()[\]{},⟨⟩⌊⌋⌈⌉]/gu)) {
    const token = match[0], at = match.index;
    if (delimiters[token]) {
      const head = (token === '(' || token === '[') && previous?.callable && previous.end === at ? previous.start : undefined;
      stack.push({ at, end: delimiters[token], head, commas: [] });
    } else if (token === ',' && stack.length) {
      stack.at(-1)!.commas.push(at);
    } else if (Object.values(delimiters).includes(token)) {
      const group = stack.pop();
      if (group?.end === token) {
        let part = group.at + 1;
        for (const end of [...group.commas, at]) { add(part, end); part = end + 1; }
        add(group.at + 1, at);
        add(group.at, at + token.length);
        if (group.head !== undefined) add(group.head, at + token.length);
      } else stack.length = 0;
    }
    previous = { start: at, end: at + token.length, callable: /^[$_\p{L}]/u.test(token) };
  }
  return result;
}

// Offsets are UTF-16, matching DOM Range and textarea APIs. Intl handles words and
// sentences across scripts, surrogate pairs and combining marks without a regex tokenizer.
export function expandOffsets(text: string, current: TextRange, context: SemanticContext = {}): TextRange | undefined {
  if (!text.length || current.start < 0 || current.end > text.length || current.start > current.end) return;
  const paragraphs = context.paragraphs ?? paragraphRanges(text);
  const paragraph = [...paragraphs].filter(r => contains(r, current)).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0] ?? { start: 0, end: text.length };
  const source = text.slice(paragraph.start, paragraph.end);
  const candidates: TextRange[] = [];
  const segments = [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(source)];
  const segmentRange = (part: (typeof segments)[number]) => ({
    start: paragraph.start + part.index, end: paragraph.start + part.index + part.segment.length,
  });
  const atWord = current.start === current.end && segments.some(part => part.isWordLike && contains(segmentRange(part), current));
  for (const part of segments) {
    if (!part.isWordLike && (atWord || !/\S/u.test(part.segment))) continue;
    candidates.push(segmentRange(part));
  }
  for (const part of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(source)) {
    candidates.push(trimRange(text, { start: paragraph.start + part.index, end: paragraph.start + part.index + part.segment.length }));
  }
  candidates.push(...expressionRanges(source, paragraph.start), ...context.structures ?? [], ...paragraphs, ...context.blocks ?? [], { start: 0, end: text.length });
  return candidates.filter(r => contains(r, current) && !equal(r, current)).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
}

const paragraphSelector = 'p,pre,li,td,th,h1,h2,h3,h4,h5,h6';
const blockSelector = '[data-markdown-block],ul,ol,blockquote,table,pre';
const proseSelector = paragraphSelector + ',blockquote,summary,label';
const ignoredSelector = 'button,input,textarea,select,script,style,svg,math,[hidden],[aria-hidden="true"],[data-selection-ignore],.katex-mathml,[data-streamdown="code-block-header"]';
type Span = { node: Text; start: number; end: number; math?: never; mathGlyph?: true } |
  { node: Element; start: number; end: number; math: true; mathGlyph?: never };
type DomText = { text: string; spans: Span[]; paragraphs: TextRange[]; blocks: TextRange[]; structures?: TextRange[] };

export function domText(root: HTMLElement, includeMath: boolean | 'display-glyphs' | 'math-glyphs' = false): DomText {
  const document = root.ownerDocument;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | (includeMath ? NodeFilter.SHOW_ELEMENT : 0));
  const spans: Span[] = [];
  let text = '', previousBlock: Element | null = null;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const element = node instanceof Element ? node : node.parentElement;
    if (!element) continue;
    const rendered = includeMath === 'math-glyphs' ? element.closest('.katex-html')
      : includeMath === 'display-glyphs' && element.closest('.katex-display .katex-html');
    // KaTeX marks its visual copy aria-hidden because it also exposes MathML.
    // Let annotations address these visible glyphs, not the hidden MathML.
    const ignored = element.closest(ignoredSelector);
    if (ignored && ignored !== rendered) continue;
    if (node instanceof Element) {
      // The visual glyph order loses structure (fractions, subscripts, etc.).
      // Project a formula as one TeX token but keep its visible DOM for ranges.
      if (!node.matches('.katex')) continue;
      const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
      const visual = node.querySelector('.katex-html');
      if (!tex || !visual?.getClientRects().length) continue;
      const display = node.closest('.katex-display');
      if (includeMath === 'math-glyphs' || (display && includeMath === 'display-glyphs')) continue;
      const block = display ?? node.closest(paragraphSelector);
      if (spans.length && block !== previousBlock && (block || previousBlock)) text += '\n\n';
      const start = text.length;
      text += display ? `\\[${tex}\\]` : `\\(${tex}\\)`;
      spans.push({ node: visual, start, end: text.length, math: true });
      previousBlock = block;
      continue;
    }
    if (!(node instanceof Text) || !node.length || (includeMath && element.closest('.katex') && !rendered) ||
        (rendered && !/[^\s\u200b]/u.test(node.data))) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    if (!range.getClientRects().length) continue; // closed details and display:none
    const block = (rendered && rendered.closest('.katex-display')) || element.closest(paragraphSelector);
    if (spans.length && block !== previousBlock && (block || previousBlock)) text += '\n\n';
    const start = text.length;
    text += node.data;
    spans.push({ node, start, end: text.length, ...(rendered ? { mathGlyph: true } : {}) });
    previousBlock = block;
  }
  function ranges(selector: string): TextRange[] {
    return [...root.querySelectorAll(selector)].flatMap(element => {
      const inside = spans.filter(span => element.contains(span.node));
      return inside.length ? [{ start: inside[0].start, end: inside.at(-1)!.end }] : [];
    });
  }
  const glyphs = includeMath === 'math-glyphs';
  const structures = glyphs ? ranges('code:not(pre code)') : undefined;
  if (structures) {
    const math = new Map<Element, TextRange>();
    for (const { node, start, end, mathGlyph } of spans) {
      if (!mathGlyph) continue;
      structures.push({ start, end });
      for (let element = node.parentElement; element && element !== root; element = element.parentElement) {
        if (element.matches('.mord,.mfrac,.sqrt,.mop,.mtext,.katex-html')) {
          const range = math.get(element);
          if (range) range.end = end; else math.set(element, { start, end });
        }
        if (element.matches('.katex-html')) break;
      }
    }
    for (const range of math.values()) structures.push(range);
  }
  return { text, spans, paragraphs: ranges(glyphs ? paragraphSelector + ',.katex-display' : paragraphSelector), blocks: ranges(blockSelector), structures };
}
export function offsetAt(spans: Span[], node: Node, offset: number, end = false): number {
  for (const span of spans) {
    if (!span.math && span.node === node) return span.start + offset;
    const range = span.node.ownerDocument.createRange(); range.selectNodeContents(span.node);
    const relation = range.comparePoint(node, offset);
    if (relation < 0) return span.start;
    if (relation === 0) {
      if (span.math) return end ? span.end : span.start;
      range.setEnd(node, offset);
      return span.start + Math.min(span.node.length, range.toString().length);
    }
  }
  return spans.at(-1)?.end ?? 0;
}
export function pointAt(spans: Span[], offset: number, end: boolean): [Node, number] {
  const boundary = (span: Span, end: boolean): [Node, number] => [span.node, end ? (span.math ? span.node.childNodes.length : span.node.length) : 0];
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    if (!end && offset === span.end && spans[i + 1]?.start === offset && (span.math || span.mathGlyph || spans[i + 1]?.math || spans[i + 1]?.mathGlyph)) continue;
    if (offset < span.start) {
      const previous = spans[Math.max(0, i - 1)];
      return end ? boundary(previous, true) : boundary(span, false);
    }
    if (offset <= span.end) return span.math ? boundary(span, end) : [span.node, offset - span.start];
  }
  const last = spans.at(-1)!;
  return boundary(last, true);
}
type SelectionContext = {
  root: HTMLElement; text: string; range: DirectedRange; semantic: SemanticContext;
  spans?: Span[];
  apply: (range: DirectedRange) => void;
};
function capture(document: Document): SelectionContext | undefined {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    if (active instanceof HTMLInputElement && active.type === 'password') return;
    const start = active.selectionStart, end = active.selectionEnd;
    if (start === null || end === null) return;
    return {
      root: active, text: active.value,
      range: { start, end, backward: active.selectionDirection === 'backward' },
      semantic: {}, apply: range => active.setSelectionRange(range.start, range.end, range.backward ? 'backward' : 'forward'),
    };
  }
  const selection = document.getSelection();
  if (!selection?.rangeCount || !selection.anchorNode || !selection.focusNode) return;
  const nativeRange = selection.getRangeAt(0);
  const ancestor = nativeRange.commonAncestorContainer;
  const element = ancestor instanceof HTMLElement ? ancestor : ancestor.parentElement;
  if (!element?.closest('.app')) return;
  const ignored = element.closest(ignoredSelector);
  if (ignored && !ignored.matches('.katex-html')) return;
  const editing = active instanceof HTMLElement && active.isContentEditable
    ? active.closest<HTMLElement>('[contenteditable]:not([contenteditable="false"])') ?? active : undefined;
  const message = element.closest<HTMLElement>('[data-message]');
  const scope = element.closest<HTMLElement>(proseSelector);
  const root = editing ?? message ?? scope ?? element;
  // Keep expansion local to the text being read, not the entire application.
  if (root.matches('.app,main,aside,nav,header,footer') ||
      !root.contains(nativeRange.startContainer) || !root.contains(nativeRange.endContainer)) return;
  const content = domText(root, 'math-glyphs');
  if (!content.spans.length) return;
  const range = {
    start: offsetAt(content.spans, nativeRange.startContainer, nativeRange.startOffset),
    end: offsetAt(content.spans, nativeRange.endContainer, nativeRange.endOffset),
    backward: offsetAt(content.spans, selection.anchorNode!, selection.anchorOffset) > offsetAt(content.spans, selection.focusNode!, selection.focusOffset),
  };
  return {
    root, text: content.text, range, semantic: content, spans: content.spans,
    apply: target => {
      const [startNode, start] = pointAt(content.spans, target.start, false);
      const [endNode, end] = pointAt(content.spans, target.end, true);
      if (target.backward) selection.setBaseAndExtent(endNode, end, startNode, start);
      else selection.setBaseAndExtent(startNode, start, endNode, end);
    },
  };
}

type SelectionPosition = Pick<SelectionContext, 'root' | 'text' | 'range'>;
const sameScope = (a: SelectionPosition | undefined, b: SelectionPosition) => a?.root === b.root && a.text === b.text;
const samePosition = (a: SelectionPosition | undefined, b: SelectionPosition) =>
  !!a && sameScope(a, b) && equal(a.range, b.range) && a.range.backward === b.range.backward;
const clickExcluded = 'a,button,summary,select,option,[role="button"],[role="switch"],[role="option"],[draggable="true"],[data-selection-ignore]';
const excludedClick = (element: Element) => element.closest(clickExcluded) ||
  (!element.matches('input,textarea') && element.closest('label'));
const plain = (event: MouseEvent) => event.button === 0 && !event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey;
const distance = (event: MouseEvent, point: { x: number; y: number }) => Math.hypot(event.clientX - point.x, event.clientY - point.y);
const caretAt = (document: Document, event: MouseEvent, context: SelectionContext) => {
  // On successive clicks the browser may select a word or line. Find the
  // actual clicked caret so that Canvas, not that native range, chooses the step.
  const position = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  if (!context.spans) return position?.offsetNode === context.root ? position.offset : undefined;
  const fallback = position ? undefined : document.caretRangeFromPoint?.(event.clientX, event.clientY);
  const node = position?.offsetNode ?? fallback?.startContainer;
  const offset = position?.offset ?? fallback?.startOffset;
  if (node && offset !== undefined && context.root.contains(node)) return offsetAt(context.spans, node, offset);
};

export class SelectionExpansion {
  private history: DirectedRange[] = [];
  private last?: SelectionPosition;

  private step(direction: 'expand' | 'shrink', context: SelectionContext, document: Document, preserveSelection = false) {
    if (!samePosition(this.last, context)) this.history = [];
    let target: DirectedRange | undefined;
    if (direction === 'expand') {
      const next = expandOffsets(context.text, context.range, context.semantic);
      if (next) { this.history.push(context.range); target = { ...next, backward: context.range.backward }; }
    } else target = this.history.pop();
    if (target) context.apply(target);
    // A repeated native click can replace Canvas's current range even at the largest step.
    else if (preserveSelection) context.apply(context.range);
    this.remember(document);
  }

  private remember(document: Document) {
    // Store offsets, not live Range objects: DOM updates can silently mutate live ranges.
    const applied = capture(document);
    this.last = applied ? { root: applied.root, text: applied.text, range: applied.range } : undefined;
  }

  change(direction: 'expand' | 'shrink', document: Document = window.document): boolean {
    const context = capture(document);
    if (!context) { this.history = []; this.last = undefined; return false; }
    this.step(direction, context, document);
    return true;
  }

  listenForClicks(document: Document = window.document) {
    let gesture: { id: number; x: number; y: number; previous?: SelectionPosition } | undefined;
    let lastClick: { root: HTMLElement; x: number; y: number } | undefined;
    // A collapsed DOM selection in read-only prose needs a visible caret.
    let caretRoot: HTMLElement | undefined;
    const marker = document.createElement('span');
    marker.className = 'message-caret';
    marker.setAttribute('aria-hidden', 'true');
    marker.setAttribute('data-selection-ignore', '');
    const paintCaret = () => {
      if (!caretRoot) return;
      const selection = document.getSelection();
      const node = selection?.anchorNode;
      const text = node?.parentElement;
      if (!caretRoot.isConnected || !selection?.isCollapsed || !selection.rangeCount ||
          !node || node.nodeType !== Node.TEXT_NODE || !text || !caretRoot.contains(node) ||
          text.isContentEditable || document.activeElement?.matches('input,textarea,button,select,[contenteditable="true"]') ||
          !document.hasFocus()) {
        marker.remove();
        return;
      }
      const bounds = selection.getRangeAt(0).getBoundingClientRect();
      if (!bounds.height) { marker.remove(); return; }
      const origin = caretRoot.getBoundingClientRect();
      marker.style.left = `${bounds.left - origin.left - caretRoot.clientLeft}px`;
      marker.style.top = `${bounds.top - origin.top - caretRoot.clientTop}px`;
      marker.style.height = `${bounds.height}px`;
      marker.style.color = getComputedStyle(text).color;
      if (marker.parentElement !== caretRoot) caretRoot.append(marker);
    };
    const layout = new ResizeObserver(paintCaret);
    function trackCaret(root?: HTMLElement) {
      if (root !== caretRoot) {
        layout.disconnect();
        marker.remove();
        caretRoot = root;
        if (root) layout.observe(root);
      }
      paintCaret();
    }
    const down = (event: PointerEvent) => {
      gesture = undefined;
      const element = event.target instanceof Element ? event.target : undefined;
      if (caretRoot && (!element || !caretRoot.contains(element) || excludedClick(element))) trackCaret();
      if (event.defaultPrevented || !plain(event) || event.pointerType !== 'mouse' || !event.isPrimary ||
          !element?.closest('.app') || excludedClick(element)) return;
      const current = this.last?.root.contains(element) ? capture(document) : undefined;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY,
        previous: current && samePosition(this.last, current) ? this.last : undefined };
    };
    const move = (event: PointerEvent) => {
      if (gesture?.id === event.pointerId && distance(event, gesture) > 4) gesture = undefined;
    };
    const cancel = () => { gesture = undefined; };
    const repeat = (press: NonNullable<typeof gesture>, event: MouseEvent, context: SelectionContext, caret?: number) => {
      const previous = press.previous;
      if (!sameScope(previous, context) || !previous || lastClick?.root !== context.root || distance(event, lastClick) > 4) return;
      const clicked = caret === undefined ? context.range : { start: caret, end: caret };
      if ((lastClick.x === event.clientX && lastClick.y === event.clientY) ||
          contains(previous.range, clicked) || (caret === undefined && event.detail > 1)) return previous;
    };
    const mouseDown = (event: MouseEvent) => {
      // Native multi-click selection happens on press. Suppress it only for
      // a click in Canvas's expansion sequence, before any paragraph flashes.
      const press = gesture;
      const element = event.target instanceof Element ? event.target : undefined;
      if (!press?.previous || event.defaultPrevented || !plain(event) || event.detail < 2 ||
          distance(event, press) > 4 || !element || excludedClick(element)) return;
      const context = capture(document);
      if (context?.root.contains(element) && repeat(press, event, context, caretAt(document, event, context))) event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      const press = gesture;
      gesture = undefined;
      const element = event.target instanceof Element ? event.target : undefined;
      if (!press || event.defaultPrevented || !plain(event) || !event.detail || distance(event, press) > 4 ||
          !element || excludedClick(element)) return;
      const context = capture(document);
      if (!context || !context.root.contains(element)) return;
      const message = context.root.matches('.message.user, .message.assistant');
      const caret = caretAt(document, event, context);
      const previous = repeat(press, event, context, caret);
      if (previous) {
        context.range = previous.range;
        this.step('expand', context, document, true);
      } else {
        // Like a normal click, start at the caret. A repeat click (or the
        // keyboard shortcut) is what takes the first expansion step.
        const at = message && caret !== undefined ? caret
          : context.range.start === context.range.end ? context.range.start : caret ?? Math.floor((context.range.start + context.range.end) / 2);
        context.apply({ start: at, end: at, backward: false });
        this.history = [];
        this.remember(document);
      }
      lastClick = { root: context.root, x: event.clientX, y: event.clientY };
      trackCaret(message ? context.root : undefined);
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('dragstart', cancel, true);
    document.addEventListener('mousedown', mouseDown, true);
    document.addEventListener('click', click);
    document.addEventListener('selectionchange', paintCaret);
    document.addEventListener('focusin', paintCaret);
    document.defaultView?.addEventListener('resize', paintCaret);
    document.defaultView?.addEventListener('blur', paintCaret);
    document.defaultView?.addEventListener('focus', paintCaret);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('dragstart', cancel, true);
      document.removeEventListener('mousedown', mouseDown, true);
      document.removeEventListener('click', click);
      document.removeEventListener('selectionchange', paintCaret);
      document.removeEventListener('focusin', paintCaret);
      document.defaultView?.removeEventListener('resize', paintCaret);
      document.defaultView?.removeEventListener('blur', paintCaret);
      document.defaultView?.removeEventListener('focus', paintCaret);
      trackCaret();
    };
  }
}
