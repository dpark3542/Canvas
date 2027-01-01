import { expandOffsets, type SemanticContext, type TextRange } from '@dpark3542/smart-select';
export { expandOffsets, paragraphRanges } from '@dpark3542/smart-select';
export type { TextRange, SemanticContext } from '@dpark3542/smart-select';
type DirectedRange = TextRange & { backward: boolean };
const contains = (outer: TextRange, inner: TextRange) => outer.start <= inner.start && outer.end >= inner.end;
const equal = (a: TextRange, b: TextRange) => a.start === b.start && a.end === b.end;
function trimRange(text: string, range: TextRange): TextRange {
  let { start, end } = range;
  while (start < end && /\s/u.test(text[start])) start++;
  while (end > start && /\s/u.test(text[end - 1])) end--;
  return { start, end };
}
function logicalLine(text: string, range: TextRange, scope: TextRange): TextRange | undefined {
  const breakBefore = range.start > 0 ? text.lastIndexOf('\n', range.start - 1) : -1;
  const breakAfter = text.indexOf('\n', range.start);
  const start = Math.max(scope.start, breakBefore + 1);
  const end = Math.min(scope.end, breakAfter < 0 ? text.length : breakAfter);
  // No boundary distinct from the paragraph.
  if (start >= end || (start === scope.start && end === scope.end)) return;
  return { start, end: text[end - 1] === '\r' ? end - 1 : end };
}

const paragraphSelector = 'p,pre,li,td,th,h1,h2,h3,h4,h5,h6';
const codeBlockSelector = '[data-streamdown="code-block"],[data-streamdown="raw-code-block"]';
const blockSelector = codeBlockSelector + ',[data-markdown-block],[data-streamdown="table-wrapper"],[data-streamdown="mermaid-block"],ul,ol,blockquote,table,pre';
const proseSelector = paragraphSelector + ',blockquote,summary,label';
const ignoredSelector = 'button,input,textarea,select,script,style,svg,math,[hidden],[aria-hidden="true"],[data-selection-ignore],.katex-mathml,[data-streamdown="code-block-header"],[data-streamdown="code-block-actions"],[data-streamdown="mermaid-block-actions"]';
type Span = { node: Text; start: number; end: number; math?: never; mathGlyph?: true } |
  { node: Element; start: number; end: number; math: true; mathGlyph?: never };
type DomText = { text: string; spans: Span[]; paragraphs: TextRange[]; blocks: TextRange[]; structures?: TextRange[] };

export function domText(root: HTMLElement, includeMath: boolean | 'display-glyphs' | 'math-glyphs' = false): DomText {
  const document = root.ownerDocument;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | (includeMath ? NodeFilter.SHOW_ELEMENT : 0));
  const spans: Span[] = [];
  let text = '', previousBlock: Element | null = null, previousCodeLine: Element | null = null;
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
      previousCodeLine = null;
      continue;
    }
    if (!(node instanceof Text) || !node.length || (includeMath && element.closest('.katex') && !rendered) ||
        (rendered && !/[^\s\u200b]/u.test(node.data))) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    if (!range.getClientRects().length) continue; // closed details and display:none
    const block = (rendered && rendered.closest('.katex-display')) || element.closest(paragraphSelector);
    // Highlighted Streamdown rows are DOM blocks without selectable newline
    // nodes. Preserve that separator for selection, without changing saved
    // annotation offsets, which use the other projections.
    const codeLine = includeMath === 'math-glyphs' ? element.closest('[data-streamdown="code-block-body"] code > span.block') : null;
    if (spans.length && block !== previousBlock && (block || previousBlock)) text += '\n\n';
    else if (codeLine && previousCodeLine && codeLine !== previousCodeLine && !text.endsWith('\n')) text += '\n';
    previousCodeLine = codeLine;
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
  return { text, spans, paragraphs: ranges(glyphs ? paragraphSelector + ',.katex-display,' + codeBlockSelector : paragraphSelector), blocks: ranges(blockSelector), structures };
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
    // At a text-node seam the start belongs to the following node. The
    // previous node's end can select a browser-inserted visual newline.
    if (!end && offset === span.end && spans[i + 1]?.start === offset) continue;
    if (offset < span.start) {
      const previous = spans[Math.max(0, i - 1)];
      return end ? boundary(previous, true) : boundary(span, false);
    }
    if (offset <= span.end) return span.math ? boundary(span, end) : [span.node, offset - span.start];
  }
  const last = spans.at(-1)!;
  return boundary(last, true);
}
/** Derive the current visual line from the rendered text, not from punctuation
 * or text-node boundaries. A highlighted code line or bold phrase can span
 * many DOM nodes, while a single text node can wrap onto several lines. */
function renderedLine(content: DomText, current: TextRange): TextRange | undefined {
  const { spans, paragraphs, text } = content;
  const anchor = spans.find(span => span.end > current.start) ?? spans.at(-1);
  if (!anchor || anchor.math || anchor.node.parentElement?.closest('.katex-display')) return;
  const code = anchor.node.parentElement?.closest('pre,' + codeBlockSelector);
  const scope = paragraphs.filter(p => contains(p, current)).reduce<TextRange | undefined>(
    (smallest, range) => !smallest || range.end - range.start < smallest.end - smallest.start ? range : smallest, undefined);
  if (!scope) return;
  // For code, prefer the actual source line (including indentation). Use
  // layout only if the renderer has not supplied a distinct line boundary.
  const sourceLine = code && logicalLine(text, current, scope);
  if (sourceLine && contains(sourceLine, current)) return sourceLine;
  const probe = anchor.node.ownerDocument.createRange();
  const bandAt = (span: Span, index: number) => {
    if (span.math) return;
    const formula = span.mathGlyph ? span.node.parentElement?.closest('.katex') : undefined;
    if (formula) return formula.getBoundingClientRect();
    const offset = Math.max(0, Math.min(index - span.start, span.node.length - 1));
    probe.setStart(span.node, offset);
    probe.setEnd(span.node, offset + 1);
    return probe.getClientRects()[0];
  };
  const origin = bandAt(anchor, current.start);
  if (!origin?.height) return;
  const center = origin.top + origin.height / 2;
  const tolerance = Math.min(7, Math.max(2, origin.height * .36));
  const rowAt = (span: Span, offset: number) => {
    const rect = bandAt(span, offset);
    if (!rect?.height) return undefined;
    const dy = rect.top + rect.height / 2 - center;
    return Math.abs(dy) <= tolerance ? 0 : Math.sign(dy);
  };
  let start = Infinity, end = -Infinity;
  for (const span of spans) {
    if (span.end <= scope.start) continue;
    if (span.start >= scope.end) break;
    const left = Math.max(scope.start, span.start), right = Math.min(scope.end, span.end);
    const first = rowAt(span, left), last = rowAt(span, right - 1);
    if (first === undefined || last === undefined || first > 0 || last < 0) continue;
    const lower = (min: number, max: number, after: boolean) => {
      while (min < max) {
        const mid = Math.floor((min + max) / 2);
        const row = rowAt(span, mid);
        if (row === undefined) return undefined;
        if (row < 0 || (after && row === 0)) min = mid + 1;
        else max = mid;
      }
      return min;
    };
    const from = first === 0 ? left : lower(left, right, false);
    if (from === undefined || from === right || rowAt(span, from) !== 0) continue;
    const to = last === 0 ? right : lower(from, right, true);
    if (to === undefined) continue;
    start = Math.min(start, from);
    end = Math.max(end, to);
  }
  if (start >= end) return;
  const range = code ? { start, end: start + text.slice(start, end).replace(/[\r\n]+$/, '').length } : trimRange(text, { start, end });
  return range.end > range.start && contains(range, current) ? range : undefined;
}

type SelectionContext = {
  root: HTMLElement; text: string; range: DirectedRange; semantic: SemanticContext;
  spans?: Span[];
  visualLine?: (range: TextRange) => TextRange | undefined;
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
    root, text: content.text, range, semantic: { ...content, prose: !element.closest('pre,' + codeBlockSelector) }, spans: content.spans, visualLine: range => renderedLine(content, range),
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

// Native browser drag selections are document-wide. Keep their endpoints in
// the pane where a gesture began without replacing ordinary selection, drag
// scrolling, copy, or the semantic expansion engine. Only an outward drag is
// frozen; returning to the original pane resumes the native selection.
function listenForSelectionBoundary(document: Document) {
  type Endpoints = { anchor: Node; anchorOffset: number; focus: Node; focusOffset: number };
  type Drag = { pane: HTMLElement; x: number; y: number; moved: boolean; outside: boolean; last?: Endpoints };
  let drag: Drag | undefined;
  const read = (pane: HTMLElement): Endpoints | undefined => {
    const selection = document.getSelection();
    if (!selection?.anchorNode || !selection.focusNode || !pane.contains(selection.anchorNode) || !pane.contains(selection.focusNode)) return;
    return { anchor: selection.anchorNode, anchorOffset: selection.anchorOffset, focus: selection.focusNode, focusOffset: selection.focusOffset };
  };
  const restore = (current: Drag) => {
    const selection = document.getSelection(), last = current.last;
    if (!selection || !last) return;
    if (selection.anchorNode === last.anchor && selection.anchorOffset === last.anchorOffset &&
        selection.focusNode === last.focus && selection.focusOffset === last.focusOffset) return;
    // A streaming message can replace a DOM node in the middle of a drag.
    // Never restore dead endpoints or allow them to reach another pane.
    if (!current.pane.contains(last.anchor) || !current.pane.contains(last.focus)) { selection.removeAllRanges(); return; }
    try { selection.setBaseAndExtent(last.anchor, last.anchorOffset, last.focus, last.focusOffset); }
    catch { selection.removeAllRanges(); }
  };
  const start = (event: MouseEvent) => {
    drag = undefined;
    const element = event.target instanceof Element ? event.target : undefined;
    if (event.defaultPrevented || !plain(event) || event.detail > 1 || !element || excludedClick(element) ||
        element.closest('input, textarea, [contenteditable="true"], .annotation-editor, .annotation-tooltip')) return;
    const pane = element.closest<HTMLElement>('[data-box-expanded]:popover-open, .conversation');
    if (pane) drag = { pane, x: event.clientX, y: event.clientY, moved: false, outside: false };
  };
  const moved = (event: MouseEvent) => {
    const current = drag;
    if (!current || !(event.buttons & 1) || !current.pane.isConnected) { drag = undefined; return; }
    current.moved ||= distance(event, current) > 4;
    if (!current.moved) return;
    if (!current.outside) current.last = read(current.pane) ?? current.last;
    const bounds = current.pane.getBoundingClientRect();
    // Vertical travel intentionally retains the browser's native autoscroll.
    // A different pane (including an overlay within these bounds) never owns
    // the focus endpoint, and horizontal travel out of the pane freezes it.
    const inVerticalBounds = event.clientY >= bounds.top && event.clientY <= bounds.bottom;
    current.outside = event.clientX < bounds.left || event.clientX >= bounds.right ||
      (inVerticalBounds && event.target instanceof Node && !current.pane.contains(event.target));
    if (current.outside) { event.preventDefault(); restore(current); }
  };
  const changed = () => {
    const current = drag;
    if (!current?.moved) return;
    if (current.outside) { restore(current); return; }
    const next = read(current.pane);
    if (next) current.last = next;
    else restore(current);
  };
  const end = (event: MouseEvent) => {
    const current = drag;
    drag = undefined;
    if (current?.moved && (current.outside || !read(current.pane))) { event.preventDefault(); restore(current); }
  };
  const cancel = () => { drag = undefined; };
  document.addEventListener('mousedown', start, true);
  document.addEventListener('mousemove', moved, true);
  document.addEventListener('mouseup', end, true);
  document.addEventListener('selectionchange', changed);
  document.addEventListener('dragstart', cancel, true);
  document.addEventListener('pointercancel', cancel, true);
  document.defaultView?.addEventListener('blur', cancel);
  return () => {
    document.removeEventListener('mousedown', start, true);
    document.removeEventListener('mousemove', moved, true);
    document.removeEventListener('mouseup', end, true);
    document.removeEventListener('selectionchange', changed);
    document.removeEventListener('dragstart', cancel, true);
    document.removeEventListener('pointercancel', cancel, true);
    document.defaultView?.removeEventListener('blur', cancel);
    cancel();
  };
}

export class SelectionExpansion {
  private history: DirectedRange[] = [];
  private last?: SelectionPosition;

  private step(direction: 'expand' | 'shrink', context: SelectionContext, document: Document, preserveSelection = false) {
    if (!samePosition(this.last, context)) this.history = [];
    let target: DirectedRange | undefined;
    if (direction === 'expand') {
      const next = expandOffsets(context.text, context.range, { ...context.semantic, line: context.visualLine?.(context.range) });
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
    let gesture: { id: number; x: number; y: number; previous?: SelectionPosition; resetAt?: number } | undefined;
    let lastClick: { root: HTMLElement; text: string; at: number; x: number; y: number } | undefined;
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
      if (event.detail < 2 || !sameScope(previous, context) || !previous || lastClick?.root !== context.root || distance(event, lastClick) > 4) return;
      const clicked = caret === undefined ? context.range : { start: caret, end: caret };
      if ((lastClick.x === event.clientX && lastClick.y === event.clientY) ||
          contains(previous.range, clicked) || (caret === undefined && event.detail > 1)) return previous;
    };
    const firstAt = (context: SelectionContext, at: number) => {
      const point = { start: at, end: at };
      return expandOffsets(context.text, point, { ...context.semantic, line: context.visualLine?.(point) });
    };
    const sameWord = (context: SelectionContext, at: number) => {
      if (lastClick?.root !== context.root || lastClick.text !== context.text) return;
      const first = firstAt(context, at);
      if (first && first.start <= lastClick.at && lastClick.at <= first.end) return first;
    };
    const mouseDown = (event: MouseEvent) => {
      // Native multi-click selection happens on press. Suppress it only for
      // a click in Canvas's expansion sequence, before any paragraph flashes.
      const press = gesture;
      const element = event.target instanceof Element ? event.target : undefined;
      if (!press?.previous || event.defaultPrevented || !plain(event) ||
          distance(event, press) > 4 || !element || excludedClick(element)) return;
      const context = capture(document);
      if (!context?.root.contains(element)) return;
      const at = caretAt(document, event, context);
      if (repeat(press, event, context, at)) {
        event.preventDefault();
      } else if (event.detail === 1 && press.previous.range.start !== press.previous.range.end) {
        // Clicking inside highlighted text can initiate a native text drag.
        // The browser then clears selection after click, overwriting our word
        // range. Claim this same-word press before that native interaction.
        const clicked = at ?? (lastClick && distance(event, lastClick) <= 4 ? lastClick.at : undefined);
        if (clicked !== undefined && sameWord(context, clicked)) {
          press.resetAt = clicked;
          event.preventDefault();
        }
      }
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
      const at = press.resetAt ?? (message && caret !== undefined ? caret
        : context.range.start === context.range.end ? context.range.start : caret ?? Math.floor((context.range.start + context.range.end) / 2));
      if (previous) {
        // Only the native multi-click sequence can advance another level.
        context.range = previous.range;
        this.step('expand', context, document, true);
      } else {
        const point = { start: at, end: at, backward: false };
        const word = event.detail === 1 && press.previous ? sameWord(context, at) : undefined;
        // A normal single click starts at the caret. An isolated re-click of
        // the same word starts over at that word, not at a wider level.
        this.history = word ? [point] : [];
        context.apply(word ? { ...word, backward: false } : point);
        this.remember(document);
      }
      lastClick = { root: context.root, text: context.text, at: previous && lastClick ? lastClick.at : at, x: event.clientX, y: event.clientY };
      trackCaret(message ? context.root : undefined);
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('dragstart', cancel, true);
    document.addEventListener('mousedown', mouseDown, true);
    document.addEventListener('click', click);
    const stopBoundary = listenForSelectionBoundary(document);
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
      stopBoundary();
      document.removeEventListener('selectionchange', paintCaret);
      document.removeEventListener('focusin', paintCaret);
      document.defaultView?.removeEventListener('resize', paintCaret);
      document.defaultView?.removeEventListener('blur', paintCaret);
      document.defaultView?.removeEventListener('focus', paintCaret);
      trackCaret();
    };
  }
}
