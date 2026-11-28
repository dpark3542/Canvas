import { useEffect, useRef, useState, type RefObject } from 'react';
import { Dialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import { annotationRange, selectedAnnotation, type Annotation, type AnnotationAnchor } from './annotations.ts';

type SelectionNote = NonNullable<ReturnType<typeof selectedAnnotation>>;
export function Annotations({ root, annotations, focus, onAdd, onInspect, onPrepare, onUnavailable }: {
  root: RefObject<HTMLDivElement | null>; annotations: Annotation[]; focus?: { id: string; request: number };
  onAdd: (annotation: Annotation) => void; onInspect: (sourceKey: string) => void; onPrepare: (note: Annotation) => boolean; onUnavailable: () => void;
}) {
  const [selected, setSelected] = useState<SelectionNote>();
  const [draft, setDraft] = useState<{ anchor: AnnotationAnchor; range: Range }>();
  const [comment, setComment] = useState('');
  const [hover, setHover] = useState<{ note: Annotation; x: number; y: number }>();
  const ranges = useRef(new Map<string, Range>());
  const resolved = useRef<number | undefined>(undefined);
  const callbacks = useRef({ onInspect, onPrepare, onUnavailable }); callbacks.current = { onInspect, onPrepare, onUnavailable };
  useEffect(() => {
    const container = root.current!;
    let frame = 0, unavailable: ReturnType<typeof setTimeout> | undefined;
    const focused = annotations.find(note => note.id === focus?.id);
    function rebuild() {
      frame = 0;
      setSelected(selectedAnnotation(container));
      const highlights: Range[] = [];
      ranges.current.clear();
      for (const note of annotations) {
        const source = container.querySelector<HTMLElement>(`[data-annotation-source="${CSS.escape(note.sourceKey)}"]`);
        const range = source && annotationRange(source, note);
        if (range) { ranges.current.set(note.id, range); highlights.push(range); }
      }
      if ('highlights' in CSS) CSS.highlights.set('canvas-annotations', new Highlight(...highlights));
      if (focused && focus && resolved.current !== focus.request) {
        const ready = callbacks.current.onPrepare(focused);
        const range = ranges.current.get(focused.id);
        if (range) {
          resolved.current = focus.request;
          clearTimeout(unavailable); unavailable = undefined;
          const node = range.startContainer.parentElement;
          node?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
          if ('highlights' in CSS) CSS.highlights.set('canvas-annotation-focus', new Highlight(range));
        } else if (ready && !unavailable) {
          unavailable = setTimeout(() => {
            unavailable = undefined;
            if (resolved.current === focus.request) return;
            const source = container.querySelector<HTMLElement>(`[data-annotation-source="${CSS.escape(focused.sourceKey)}"]`);
            if (source && annotationRange(source, focused)) { schedule(); return; }
            resolved.current = focus.request;
            container.querySelector<HTMLElement>(`[data-message-key="${CSS.escape(focused.sourceKey.split('|')[0])}"]`)?.scrollIntoView({ block: 'center' });
            callbacks.current.onUnavailable();
          }, 1500);
        }
      }
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(rebuild); };
    const observer = new MutationObserver(schedule);
    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['open', 'hidden'] });
    const resize = new ResizeObserver(schedule); resize.observe(container);
    const content = container.querySelector('.conversation-inner'); if (content) resize.observe(content);
    rebuild();
    return () => { observer.disconnect(); resize.disconnect(); cancelAnimationFrame(frame); clearTimeout(unavailable); ranges.current.clear(); if ('highlights' in CSS) { CSS.highlights.delete('canvas-annotations'); CSS.highlights.delete('canvas-annotation-focus'); } };
  }, [annotations, focus, root]);
  useEffect(() => {
    const container = root.current!;
    function changed() {
      const current = selectedAnnotation(container);
      setSelected(current);
      if (current) callbacks.current.onInspect(current.anchor.sourceKey);
    }
    function key(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey && event.key.toLowerCase() === 'm') {
        const current = selectedAnnotation(container);
        if (current) { event.preventDefault(); setDraft(current); setComment(''); }
      }
    }
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const keep = () => { clearTimeout(hideTimer); hideTimer = undefined; };
    const hide = () => { keep(); setHover(undefined); };
    const leave = () => { if (!hideTimer) hideTimer = setTimeout(hide, 180); };
    const scroll = () => { hide(); changed(); };
    function pointer(event: PointerEvent) {
      if (event.target instanceof Element && event.target.closest('.annotation-tooltip')) { keep(); return; }
      for (const [id, range] of ranges.current) {
        if ([...range.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom)) {
          const note = annotations.find(note => note.id === id);
          if (note) {
            keep();
            const bounds = container.getBoundingClientRect(), height = Math.min(300, innerHeight * .45, Math.max(60, bounds.height - 16));
            setHover({ note, x: Math.max(bounds.left + 4, Math.min(event.clientX + 12, innerWidth - 328)), y: Math.max(bounds.top + 4, event.clientY + height + 18 < bounds.bottom ? event.clientY + 18 : event.clientY - height - 8) });
          }
          return;
        }
      }
      leave();
    }
    document.addEventListener('selectionchange', changed); document.addEventListener('keydown', key);
    container.addEventListener('pointermove', pointer); container.addEventListener('pointerleave', leave); container.addEventListener('scroll', scroll);
    return () => { keep(); document.removeEventListener('selectionchange', changed); document.removeEventListener('keydown', key); container.removeEventListener('pointermove', pointer); container.removeEventListener('pointerleave', leave); container.removeEventListener('scroll', scroll); };
  }, [root, annotations]);
  useEffect(() => { setHover(old => old && annotations.some(note => note.id === old.note.id) ? old : undefined); }, [annotations]);
  useEffect(() => {
    if ('highlights' in CSS && draft) CSS.highlights.set('canvas-annotation-selection', new Highlight(draft.range));
    return () => { if ('highlights' in CSS) CSS.highlights.delete('canvas-annotation-selection'); };
  }, [draft]);
  const bounds = root.current?.getBoundingClientRect();
  const selectionTop = selected && bounds ? (selected.rect.top - 40 >= bounds.top ? selected.rect.top - 40 : selected.rect.bottom + 6) : 8;
  return <>
    {selected && !draft && annotations.length < 32 && <button type="button" className="annotation-add" aria-label="Annotate selected text" title="Add a comment · Ctrl/⌘ Alt M" style={{ left: Math.max((bounds?.left ?? 0) + 4, Math.min(selected.rect.right - 105, innerWidth - 150)), top: Math.max(8, Math.min(selectionTop, (bounds?.bottom ?? innerHeight) - 36)) }} onPointerDown={event => event.preventDefault()} onClick={() => { setDraft(selected); setComment(''); }}><Icon name="comment" size={15} />Comment</button>}
    {hover && !draft && <div className="annotation-tooltip" role="tooltip" style={{ left: hover.x, top: hover.y, maxHeight: Math.min(300, innerHeight * .45, Math.max(60, (bounds?.height ?? innerHeight) - 16)) }}>{hover.note.comment}</div>}
    {draft && <Dialog title="Add annotation" onClose={() => setDraft(undefined)}><form onSubmit={event => {
      event.preventDefault(); if (!comment.trim()) return;
      onAdd({ ...draft.anchor, id: crypto.randomUUID(), comment: comment.trim() });
      setDraft(undefined); setSelected(undefined); window.getSelection()?.removeAllRanges();
    }}><blockquote className="annotation-quote">{draft.anchor.quote}</blockquote><label>Comment<textarea autoFocus rows={4} maxLength={8000} required value={comment} onChange={event => setComment(event.target.value)} /></label><div className="dialog-actions"><button type="button" onClick={() => setDraft(undefined)}>Cancel</button><button className="primary" disabled={!comment.trim()}>Add annotation</button></div></form></Dialog>}
  </>;
}
