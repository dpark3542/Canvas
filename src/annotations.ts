import type { AnnotationLocation, PromptAnnotation } from '../shared.ts';
import { domText, offsetAt, pointAt } from './selection.ts';

export type Annotation = PromptAnnotation & AnnotationLocation & { id: string };
export type AnnotationAnchor = Omit<Annotation, 'id' | 'comment'>;
export function locateQuote(text: string, anchor: Pick<Annotation, 'start' | 'end' | 'quote' | 'prefix' | 'suffix'>) {
  if (!anchor.quote) return;
  if (text.slice(anchor.start, anchor.end) === anchor.quote && (!anchor.prefix || text.slice(Math.max(0, anchor.start - anchor.prefix.length), anchor.start) === anchor.prefix) && (!anchor.suffix || text.slice(anchor.end, anchor.end + anchor.suffix.length) === anchor.suffix)) return { start: anchor.start, end: anchor.end };
  let best: { start: number; end: number; score: number } | undefined;
  for (let start = text.indexOf(anchor.quote); start !== -1; start = text.indexOf(anchor.quote, start + 1)) {
    const end = start + anchor.quote.length;
    const score = Number(!!anchor.prefix && text.slice(Math.max(0, start - anchor.prefix.length), start) === anchor.prefix) * 2 + Number(!!anchor.suffix && text.slice(end, end + anchor.suffix.length) === anchor.suffix) * 2 - Math.abs(start - anchor.start) / Math.max(1, text.length);
    if (!best || score > best.score) best = { start, end, score };
  }
  return best && { start: best.start, end: best.end };
}
export function selectedAnnotation(container: HTMLElement): { anchor: AnnotationAnchor; rect: DOMRect; range: Range } | undefined {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || (active instanceof HTMLElement && active.isContentEditable)) return;
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const startElement = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer as Element : range.startContainer.parentElement;
  const source = startElement?.closest<HTMLElement>('[data-annotation-source]');
  if (!source || !container.contains(source) || !source.contains(range.endContainer)) return;
  if (startElement?.closest('summary,button,input,textarea,select,[data-selection-ignore]')) return;
  const displayMathAt = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest('.katex-display .katex-html');
  const projection = displayMathAt(range.startContainer) || displayMathAt(range.endContainer) ? 'display-glyphs' : undefined;
  const content = domText(source, projection ?? true);
  const start = offsetAt(content.spans, range.startContainer, range.startOffset);
  const end = offsetAt(content.spans, range.endContainer, range.endOffset, true);
  const quote = content.text.slice(start, end);
  if (!quote.trim() || quote.length > 16_000) return;
  const hasMath = content.spans.some(span => span.math && span.end > start && span.start < end);
  const target = hasMath ? document.createRange() : range.cloneRange();
  if (hasMath) {
    target.setStart(...pointAt(content.spans, start, false));
    target.setEnd(...pointAt(content.spans, end, true));
  }
  const rect = target.getBoundingClientRect(), bounds = container.getBoundingClientRect();
  if (!rect.height || rect.bottom < bounds.top || rect.top > bounds.bottom) return;
  const article = source.closest<HTMLElement>('[data-message]');
  return { anchor: { sourceKey: source.dataset.annotationSource!, source: `${article?.getAttribute('aria-label') ?? 'Conversation'} · ${article?.dataset.position ?? ''}`, start, end, quote, prefix: content.text.slice(Math.max(0, start - 48), start), suffix: content.text.slice(end, end + 48), ...(projection ? { projection } : {}) }, rect, range: target };
}
export function annotationRange(root: HTMLElement, annotation: Pick<Annotation, 'start' | 'end' | 'quote' | 'prefix' | 'suffix' | 'projection'>): Range | undefined {
  let content = domText(root, annotation.projection ?? true);
  let location = locateQuote(content.text, annotation);
  if (!location && !annotation.projection) {
    // Existing annotations used visible text offsets without a TeX projection.
    content = domText(root);
    location = locateQuote(content.text, annotation);
  }
  if (!location || !content.spans.length) return;
  const range = document.createRange();
  const [startNode, start] = pointAt(content.spans, location.start, false);
  const [endNode, end] = pointAt(content.spans, location.end, true);
  range.setStart(startNode, start); range.setEnd(endNode, end);
  return range.getClientRects().length ? range : undefined;
}

/** Reveal the exact text, including excerpts inside scrollable tool/code blocks. */
export function scrollToAnnotation(container: HTMLElement, range: Range, behavior: ScrollBehavior) {
  const modal = range.startContainer.parentElement?.closest<HTMLElement>('[data-box-expanded]:popover-open');
  if (modal) container = modal;
  const rect = range.getBoundingClientRect();
  let top = rect.top, left = rect.left;
  for (let node = range.startContainer.parentElement; node && node !== container; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (!/(?:auto|scroll)/.test(style.overflowX + style.overflowY)) continue;
    const bounds = node.getBoundingClientRect();
    const clamp = (next: number, max: number) => Math.min(Math.max(0, next), Math.max(0, max));
    const targetTop = /auto|scroll/.test(style.overflowY) && (top < bounds.top || top + rect.height > bounds.bottom)
      ? clamp(node.scrollTop + top - bounds.top - 8, node.scrollHeight - node.clientHeight) : node.scrollTop;
    const targetLeft = /auto|scroll/.test(style.overflowX) && (left < bounds.left || left + rect.width > bounds.right)
      ? clamp(node.scrollLeft + left - bounds.left - 8, node.scrollWidth - node.clientWidth) : node.scrollLeft;
    top -= targetTop - node.scrollTop;
    left -= targetLeft - node.scrollLeft;
    if (targetTop !== node.scrollTop || targetLeft !== node.scrollLeft) node.scrollTo({ top: targetTop, left: targetLeft, behavior });
  }
  const inset = rect.height < container.clientHeight ? (container.clientHeight - rect.height) / 2 : 24;
  container.scrollTo({ top: container.scrollTop + top - container.getBoundingClientRect().top - inset, behavior });
}
