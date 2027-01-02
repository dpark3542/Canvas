import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { PromptAnnotation } from '../shared.ts';
import type { AnnotationEdit } from './Conversation.tsx';
import { matches, shortcuts } from './shortcuts.ts';
import { AnnotationMath } from './AnnotationMath.tsx';
import { Icon } from './Icon.tsx';
import { annotationRange, scrollToAnnotation, selectedAnnotation, type Annotation } from './annotations.ts';

type SelectionNote = NonNullable<ReturnType<typeof selectedAnnotation>>;
const expandedBox = (range?: Range) => range?.startContainer.parentElement?.closest<HTMLElement>('[data-box-expanded]:popover-open');
type SentTarget = { source?: string; anchored?: string; ready: boolean };

export function Annotations({ root, annotations, focus, sentJump, historyStatus, onAdd, onInspect, onPrepare, onPrepareSent, onSave, onUnavailable }: {
  root: RefObject<HTMLDivElement | null>; annotations: Annotation[]; focus?: { id: string; request: number };
  sentJump?: { note: PromptAnnotation; edit?: AnnotationEdit; rect?: DOMRect; reviewer?: boolean };
  historyStatus?: string;
  onAdd: (annotation: Annotation) => void; onSave?: (edit: AnnotationEdit, comment: string) => Promise<unknown>; onInspect: (sourceKey: string) => void;
  onPrepare: (sourceKey: string) => boolean; onPrepareSent: (note: PromptAnnotation) => SentTarget; onUnavailable: (sent?: boolean) => void;
}) {
  const [selected, setSelected] = useState<SelectionNote>();
  const [draft, setDraft] = useState<Omit<SelectionNote, 'range'> & { range?: Range; edit?: AnnotationEdit; original?: string }>();
  const [saveError, setSaveError] = useState('');
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const editor = useRef<HTMLFormElement>(null);
  const commentButton = useRef<HTMLButtonElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [comment, setComment] = useState('');
  const [hover, setHover] = useState<{ note: Annotation; rect: DOMRect; box?: HTMLElement | null }>();
  const tooltip = useRef<HTMLDivElement>(null);
  const dismissal = useRef(draft);
  dismissal.current = draft;
  const ranges = useRef(new Map<string, Range>());
  const resolved = useRef<number | undefined>(undefined);
  const callbacks = useRef({ onInspect, onPrepare, onPrepareSent, onUnavailable }); callbacks.current = { onInspect, onPrepare, onPrepareSent, onUnavailable };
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
        const ready = callbacks.current.onPrepare(focused.sourceKey);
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
    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['open', 'hidden', 'data-focus-box'] });
    const resize = new ResizeObserver(schedule); resize.observe(container);
    const content = container.querySelector('.conversation-inner'); if (content) resize.observe(content);
    rebuild();
    return () => { observer.disconnect(); resize.disconnect(); cancelAnimationFrame(frame); clearTimeout(unavailable); ranges.current.clear(); if ('highlights' in CSS) { CSS.highlights.delete('canvas-annotations'); CSS.highlights.delete('canvas-annotation-focus'); } };
  }, [annotations, focus, root]);
  const retrySent = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    const container = root.current;
    if (!sentJump || !container) return;
    const note = sentJump.note;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const name = sentJump.reviewer ? 'canvas-reviewer-annotation' : 'canvas-sent-annotation', alpha = '--sent-annotation-alpha';
    let frame = 0, fade = 0, expiry: ReturnType<typeof setTimeout> | undefined;
    let unavailable: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => { if (!frame && !finished) frame = requestAnimationFrame(find); };
    let finished = false;
    const observer = new MutationObserver(schedule);
    retrySent.current = schedule;
    const clearHighlight = () => {
      if ('highlights' in CSS) CSS.highlights.delete(name);
      container.style.removeProperty(alpha);
    };
    function reveal(range: Range) {
      scrollToAnnotation(container!, range, reduce ? 'instant' : 'smooth');
      if (!('highlights' in CSS)) return;
      const highlight = new Highlight(range);
      highlight.priority = 1;
      container!.style.setProperty(alpha, '1');
      CSS.highlights.set(name, highlight);
      // Start solid, but wait until a long smooth scroll reaches the
      // excerpt before counting down its visible hold.
      const began = performance.now();
      function waitForExcerpt(now: number) {
        const bounds = (expandedBox(range) ?? container!).getBoundingClientRect();
        const first = range.getClientRects()[0];
        if (now - began < 3000 && first && (first.bottom <= bounds.top || first.top >= bounds.bottom)) {
          fade = requestAnimationFrame(waitForExcerpt);
          return;
        }
        expiry = setTimeout(() => {
          if (reduce) { clearHighlight(); return; }
          const start = performance.now();
          function step(time: number) {
            const amount = Math.max(0, 1 - (time - start) / 700);
            if (amount === 0) clearHighlight();
            else {
              container!.style.setProperty(alpha, String(amount));
              fade = requestAnimationFrame(step);
            }
          }
          fade = requestAnimationFrame(step);
        }, 750);
      }
      fade = requestAnimationFrame(waitForExcerpt);
    }
    function find() {
      frame = 0;
      const { source, anchored, ready } = callbacks.current.onPrepareSent(note);
      const article = source && container!.querySelector<HTMLElement>(`[data-message-key="${CSS.escape(source)}"]`);
      const target = anchored && container!.querySelector<HTMLElement>(`[data-annotation-source="${CSS.escape(anchored)}"]`);
      const range = note.anchor
        ? target && annotationRange(target, { ...note.anchor, quote: note.quote })
        : article && [...article.querySelectorAll<HTMLElement>('[data-annotation-source]')]
          .map(element => annotationRange(element, { quote: note.quote, start: 0, end: note.quote.length, prefix: '', suffix: '' }))
          .find(Boolean);
      const openEdit = (rect: DOMRect, range?: Range) => {
        if (!sentJump?.edit || saving.current) return;
        setSelected(undefined); setHover(undefined); setSaveError('');
        setComment(note.comment);
        setDraft({
          anchor: { sourceKey: anchored ?? source ?? '', start: 0, end: note.quote.length, prefix: '', suffix: '', ...note.anchor, quote: note.quote, source: note.source },
          rect, range, edit: sentJump.edit, original: note.comment,
        });
      };
      if (range) {
        finished = true; observer.disconnect(); clearTimeout(unavailable);
        if (sentJump?.edit) {
          scrollToAnnotation(container!, range, reduce ? 'instant' : 'smooth');
          openEdit(range.getBoundingClientRect(), range);
        } else reveal(range);
      } else if (ready && !unavailable) {
        unavailable = setTimeout(() => {
          finished = true; observer.disconnect();
          // The historical excerpt is helpful for navigation, not required
          // to edit the saved comment and resend its original turn.
          if (sentJump?.edit && sentJump.rect) openEdit(sentJump.rect);
          else callbacks.current.onUnavailable(true);
        }, 1500);
      } else if (!ready) {
        clearTimeout(unavailable); unavailable = undefined;
      }
    }
    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['open', 'hidden', 'data-focus-box'] });
    find();
    return () => {
      retrySent.current = undefined;
      observer.disconnect(); cancelAnimationFrame(frame); cancelAnimationFrame(fade);
      clearTimeout(expiry); clearTimeout(unavailable); clearHighlight();
    };
  }, [root, sentJump]);
  useLayoutEffect(() => { retrySent.current?.(); }, [historyStatus]);
  useEffect(() => {
    const container = root.current!;
    function changed() {
      const current = selectedAnnotation(container);
      setSelected(current);
      if (current) callbacks.current.onInspect(current.anchor.sourceKey);
    }
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || dismissal.current || annotations.length >= 32) return;
      const enter = matches(event, 'send');
      const shortcut = (event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey && event.key.toLowerCase() === 'm';
      if (!enter && !shortcut) return;
      // Enter on a focused control still activates that control. A native
      // selection in read-only conversation text opens the same editor as
      // the Comment button, never the composer send path.
      if (enter && event.target instanceof Element && event.target.closest('button, a, input, textarea, select, summary, [role="button"], [contenteditable="true"]')) return;
      const current = selectedAnnotation(container);
      if (current) { event.preventDefault(); event.stopPropagation(); openComment(current); }
    }
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const keep = () => { clearTimeout(hideTimer); hideTimer = undefined; };
    const hide = () => { keep(); setHover(undefined); };
    const leave = () => { if (!hideTimer) hideTimer = setTimeout(hide, 180); };
    const scroll = () => { hide(); changed(); };
    function pointer(event: PointerEvent) {
      if (event.target instanceof Element && event.target.closest('.annotation-tooltip')) { keep(); return; }
      for (const [id, range] of ranges.current) {
        const rect = [...range.getClientRects()].find(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom);
        if (rect) {
          const note = annotations.find(note => note.id === id);
          if (note) {
            keep();
            const box = expandedBox(range);
            setHover({ note, box, rect });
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
    if ('highlights' in CSS && draft?.range) CSS.highlights.set('canvas-annotation-selection', new Highlight(draft.range));
    return () => { if ('highlights' in CSS) CSS.highlights.delete('canvas-annotation-selection'); };
  }, [draft]);
  useLayoutEffect(() => {
    const panel = editor.current, container = expandedBox(draft?.range) ?? root.current, field = textarea.current;
    if (!draft || !panel || !container || !field) return;
    const viewport = window.visualViewport;
    const gap = 8;
    function position() {
      const pane = container!.getBoundingClientRect();
      const selection = draft!.range?.getBoundingClientRect();
      const quote = selection?.width && selection.height ? selection : draft!.rect;
      const viewportLeft = viewport?.offsetLeft ?? 0, viewportTop = viewport?.offsetTop ?? 0;
      const left = Math.max(pane.left, viewportLeft) + gap;
      const right = Math.min(pane.right, viewportLeft + (viewport?.width ?? innerWidth)) - gap;
      const viewportBottom = viewportTop + (viewport?.height ?? innerHeight);
      const paneTop = Math.max(pane.top, viewportTop), paneBottom = Math.min(pane.bottom, viewportBottom);
      const usePane = paneBottom - paneTop >= 144;
      const top = (usePane ? paneTop : viewportTop) + gap;
      const bottom = (usePane ? paneBottom : viewportBottom) - gap;
      const width = Math.max(1, Math.min(320, right - left));
      panel!.style.width = `${width}px`;
      panel!.style.maxHeight = `${Math.max(1, bottom - top)}px`;
      const height = panel!.offsetHeight;
      const below = quote.bottom + gap, above = quote.top - gap - height;
      const fitsBelow = below + height <= bottom && below >= top;
      const fitsAbove = above >= top && above + height <= bottom;
      const beside = !fitsBelow && !fitsAbove && quote.right + gap + width <= right;
      const preferred = fitsBelow ? below : fitsAbove ? above : beside ? quote.top : below;
      panel!.style.left = `${Math.max(left, Math.min(beside ? quote.right + gap : quote.left, right - width))}px`;
      panel!.style.top = `${Math.max(top, Math.min(preferred, bottom - height))}px`;
    }
    position();
    field.focus({ preventScroll: true });
    const resize = new ResizeObserver(position);
    resize.observe(container); resize.observe(panel);
    container.addEventListener('scroll', position);
    window.addEventListener('resize', position);
    viewport?.addEventListener('resize', position); viewport?.addEventListener('scroll', position);
    return () => {
      resize.disconnect();
      container.removeEventListener('scroll', position);
      window.removeEventListener('resize', position);
      viewport?.removeEventListener('resize', position); viewport?.removeEventListener('scroll', position);
    };
  }, [draft, root]);
  function openComment(note: SelectionNote) { setDraft(note); setComment(''); setSaveError(''); }
  function closeEditor() {
    setDraft(undefined); setSelected(undefined); setHover(undefined); setComment(''); setSaveError(''); window.getSelection()?.removeAllRanges();
  }
  // One dismissal owner for both the editor and its selection affordance.
  // Register before fullscreen layers are opened, rather than on each render.
  // An outside click still reaches its original target (e.g. the composer).
  useEffect(() => {
    function conversationSelection() {
      const selection = window.getSelection(), active = document.activeElement;
      if (!selection?.rangeCount || selection.isCollapsed || !root.current?.contains(selection.anchorNode) ||
          active?.matches('input, textarea, [contenteditable="true"]')) return;
      return selection.getRangeAt(0);
    }
    function outside(event: PointerEvent) {
      if (saving.current) return;
      const path = event.composedPath();
      if (dismissal.current) {
        if (editor.current && !path.includes(editor.current)) closeEditor();
      } else if (root.current && !path.includes(root.current) && !path.includes(commentButton.current!) && conversationSelection()) {
        // The browser may leave a selection intact when a sidebar control
        // suppresses its native pointer action. A click away still clears it.
        closeEditor();
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.defaultPrevented || !matches(event, 'dismiss')) return;
      const draft = dismissal.current, container = root.current;
      const selection = conversationSelection();
      if (!draft && !selection) return;
      const box = expandedBox(draft?.range ?? selection);
      // Unrelated higher-priority dialogs and popovers keep their own Escape.
      if (document.querySelector('dialog[open], .capability-picker') ||
          [...document.querySelectorAll(':popover-open')].some(open => open !== box)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (saving.current || event.repeat) return;
      closeEditor();
      if (box) box.querySelector<HTMLElement>('.canvas-box-close')?.focus({ preventScroll: true });
      else container?.focus({ preventScroll: true });
    }
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', escape, true); };
  }, [root]);
  // Choose the nearest side of the hovered line using the real tooltip size,
  // not its maximum allowed height. Cap long comments to the available side.
  useLayoutEffect(() => {
    const panel = tooltip.current, pane = hover?.box ?? root.current;
    if (!hover || draft || !panel || !pane) return;
    function position() {
      const area = pane!.getBoundingClientRect(), viewport = window.visualViewport, gap = 8;
      const left = Math.max(area.left, viewport?.offsetLeft ?? 0) + gap;
      const right = Math.min(area.right, (viewport?.offsetLeft ?? 0) + (viewport?.width ?? innerWidth)) - gap;
      const top = Math.max(area.top, viewport?.offsetTop ?? 0) + gap;
      const bottom = Math.min(area.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight)) - gap;
      const width = Math.max(1, Math.min(320, right - left));
      panel!.style.width = `${width}px`;
      const maxHeight = Math.max(1, Math.min(300, (viewport?.height ?? innerHeight) * .45, bottom - top));
      panel!.style.maxHeight = `${maxHeight}px`;
      const { rect } = hover!;
      const below = Math.max(0, bottom - rect.bottom - gap), above = Math.max(0, rect.top - gap - top);
      const height = Math.min(maxHeight, panel!.scrollHeight + (panel!.offsetHeight - panel!.clientHeight));
      const placeBelow = height <= below || (height > above && below >= above);
      panel!.style.maxHeight = `${Math.max(1, Math.min(maxHeight, placeBelow ? below : above))}px`;
      const actual = panel!.getBoundingClientRect().height;
      panel!.style.left = `${Math.max(left, Math.min(rect.left, right - width))}px`;
      panel!.style.top = `${Math.max(top, Math.min(placeBelow ? rect.bottom + gap : rect.top - gap - actual, bottom - actual))}px`;
    }
    position();
    const resize = new ResizeObserver(position); resize.observe(pane); resize.observe(panel);
    window.addEventListener('resize', position);
    return () => { resize.disconnect(); window.removeEventListener('resize', position); };
  }, [hover, draft, root]);
  async function submitAnnotation() {
    if (!draft || !comment.trim() || saving.current) return;
    if (draft.edit) {
      if (!onSave || comment.trim() === draft.original) return;
      saving.current = true; setBusy(true); setSaveError('');
      try { await onSave(draft.edit, comment.trim()); closeEditor(); }
      catch (error) { setSaveError(error instanceof Error ? error.message : 'Couldn’t save annotation.'); }
      finally { saving.current = false; setBusy(false); }
      return;
    }
    onAdd({ ...draft.anchor, id: crypto.randomUUID(), comment: comment.trim() });
    closeEditor();
  }
  const box = expandedBox((draft ?? selected)?.range) ?? (hover?.box?.matches(':popover-open') ? hover.box : undefined);
  // The transient Comment action must not intercept permanent controls (for
  // example Copy/Expand above a selected code block). Find the closest free
  // position using their actual viewport rectangles, not assumed header sizes.
  useLayoutEffect(() => {
    const button = commentButton.current;
    const pane = box ?? root.current;
    if (!selected || draft || !button || !pane) return;
    const position = () => {
      const area = pane.getBoundingClientRect(), quote = selected.range.getBoundingClientRect();
      const { width, height } = button.getBoundingClientRect(), gap = 4;
      const left = Math.max(gap, area.left + gap), right = Math.min(innerWidth - gap, area.right - gap) - width;
      const top = Math.max(gap, area.top + gap), bottom = Math.min(innerHeight - gap, area.bottom - gap) - height;
      if (right < left || bottom < top) { button.style.visibility = 'hidden'; return; }
      const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
      const x = clamp(quote.right - width, left, right);
      const above = quote.top - height - 6, below = quote.bottom + 6;
      const y = clamp(above >= top ? above : below, top, bottom);
      const obstacles = [...pane.querySelectorAll<HTMLElement>('button, [role="button"], summary, a[href]')]
        .filter(element => element !== button && !element.closest('.annotation-add, .annotation-editor'))
        .map(element => element.getBoundingClientRect())
        .filter(rect => rect.width && rect.height && rect.right > left && rect.left < right + width && rect.bottom > top && rect.top < bottom + height);
      const xs = new Set([x, left, right]), ys = new Set([y, clamp(below, top, bottom), top, bottom]);
      for (const rect of obstacles) {
        xs.add(clamp(rect.left - width - gap, left, right)); xs.add(clamp(rect.right + gap, left, right));
        ys.add(clamp(rect.top - height - gap, top, bottom)); ys.add(clamp(rect.bottom + gap, top, bottom));
      }
      let best: { x: number; y: number; score: number } | undefined;
      for (const px of xs) for (const py of ys) {
        const score = Math.abs(px - x) + Math.abs(py - y);
        if (best && score >= best.score) continue;
        if (obstacles.some(rect => px < rect.right && px + width > rect.left && py < rect.bottom && py + height > rect.top)) continue;
        best = { x: px, y: py, score };
      }
      button.style.visibility = best ? 'visible' : 'hidden';
      if (best) { button.style.left = `${best.x}px`; button.style.top = `${best.y}px`; }
    };
    let frame = 0;
    // Child layout can shift after the selection event, for example when a
    // highlighted block or an image finishes loading. Refresh on resize and
    // after newly mounted copy/expand controls change their geometry.
    const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; position(); }); };
    const resize = new ResizeObserver(schedule);
    resize.observe(pane); resize.observe(button);
    const content = pane.querySelector('.conversation-inner');
    if (content) resize.observe(content);
    const observer = new MutationObserver(schedule);
    observer.observe(pane, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-focus-box', 'open'] });
    position();
    pane.addEventListener('scroll', position, { passive: true, capture: true });
    window.addEventListener('resize', position);
    return () => { cancelAnimationFrame(frame); resize.disconnect(); observer.disconnect(); pane.removeEventListener('scroll', position, true); window.removeEventListener('resize', position); };
  }, [selected, draft, box, root]);
  const controls = <>
    {selected && !draft && annotations.length < 32 && <button ref={commentButton} type="button" className="annotation-add" aria-label="Annotate selected text" title="Add a comment · Enter / Ctrl/⌘ Alt M" onPointerDown={event => event.preventDefault()} onClick={() => openComment(selected)}><Icon name="comment" size={15} />Comment</button>}
    {hover && !draft && <div ref={tooltip} className="annotation-tooltip" role="tooltip"><AnnotationMath text={hover.note.comment} /></div>}
    {draft && <form ref={editor} className="annotation-editor" role="dialog" aria-label={draft.edit ? "Edit annotation" : "Add annotation"} onSubmit={event => { event.preventDefault(); void submitAnnotation(); }}>
      <blockquote className="annotation-quote" title={draft.anchor.quote}><AnnotationMath text={draft.anchor.quote} /></blockquote>
      <textarea ref={textarea} aria-label="Comment" aria-description={draft.edit ? "Enter resends this turn with the edited annotation and replaces later replies. Shift+Enter inserts a new line." : "Enter adds the annotation. Shift+Enter inserts a new line."} readOnly={busy} placeholder="Write a comment…" rows={2} maxLength={8000} value={comment} onChange={event => { setComment(event.target.value); setSaveError(''); }} onKeyDown={event => {
        if (event.key === 'Escape') return; // Handled by the shared dismissal owner.
        event.stopPropagation();
        if (matches(event.nativeEvent, 'send') && event.keyCode !== 229) {
          event.preventDefault(); if (!event.repeat) void submitAnnotation();
        }
      }} />
      {saveError && <div role="alert">{saveError}</div>}
      <div className="annotation-editor-actions">
        <button type="button" disabled={busy} onClick={() => { closeEditor(); root.current?.focus({ preventScroll: true }); }}>Cancel</button>
        {draft.edit ? <button className="send" type="submit" aria-label="Send prompt" aria-busy={busy} title={`Send · ${shortcuts.send.label}`} disabled={busy || !comment.trim() || comment.trim() === draft.original}><Icon name="arrow" size={21} /></button>
          : <button className="send" type="submit" aria-label="Add annotation" title={`Add annotation · ${shortcuts.send.label}`} disabled={busy || !comment.trim()}><Icon name="arrow" size={21} /></button>}
      </div>
    </form>}
  </>;
  return box ? createPortal(controls, box) : controls;
}
