import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Streamdown } from 'streamdown';
import { code } from '@streamdown/code';
import { createMathPlugin } from '@streamdown/math';
import { createMermaidPlugin } from '@streamdown/mermaid';
import 'katex/dist/katex.min.css';
import { messageText, visibleMessages, type Block, type HistoryPage, type HistoryPosition, type Message, type Transcript } from '../shared.ts';
import { Disclosure, ToolBlock, ToolOutput } from './ToolActivity.tsx';
import { Annotations } from './Annotations.tsx';
import type { Annotation } from './annotations.ts';
import { conversationTurns, messageKey, type Turn } from './turns.ts';
import { Icon } from './Icon.tsx';
import { CopyButton } from './CopyButton.tsx';

const mermaidConfig = { securityLevel: 'strict' as const, startOnLoad: false, fontFamily: '-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif' };
const plugins = { code, math: createMathPlugin({ singleDollarTextMath: true }), mermaid: createMermaidPlugin({ config: mermaidConfig }) };
const mermaidOptions = { config: mermaidConfig };
export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return <Streamdown className="markdown" plugins={plugins} mermaid={mermaidOptions} mode="streaming" isAnimating={streaming} controls={false} lineNumbers={false} skipHtml>{text}</Streamdown>;
});
export type RewriteRequest = { position: number; text: string };
const noAnnotations: Annotation[] = [];

const MessageView = memo(function MessageView({ message, position, tools, argumentText, turn, expanded, pins, busy, canRewrite, onExpand, onInspect, onRewrite }: {
  message: Message; position: number; tools: Transcript['tools']; argumentText: Transcript['argumentText']; turn: Turn; expanded: boolean; pins: Set<string>; busy: boolean; canRewrite: boolean;
  onExpand: (anchor: HTMLElement) => void; onInspect: (key: string) => void; onRewrite: (request: RewriteRequest) => void;
}) {
  const key = messageKey(message, position);
  const label = message.role === 'user' ? 'You' : message.role === 'assistant' ? 'Pi' : message.role;
  const streaming = busy && message.role === 'assistant' && message.stopReason === 'pending';
  const header = turn.steps[0]?.key.split('|')[0] === key;
  const stepKeys = new Set(turn.steps.map(step => step.key));
  const disclosed = expanded || turn.steps.some(step => pins.has(step.key));
  const finalText = message.role === 'assistant' ? message.content.filter((block, index) => block?.type === 'text' && !stepKeys.has(`${key}|${index}`)).map(block => block.type === 'text' ? block.text : '').join('\n\n') : '';
  const show = (index: number) => !stepKeys.has(`${key}|${index}`) || expanded || turn.active === `${key}|${index}` || pins.has(`${key}|${index}`);
  const folded = message.role === 'assistant' && !header && !message.content.some((_, index) => show(index)) && !message.errorMessage;
  const summaryOnly = header && message.role === 'assistant' && !message.content.some((_, index) => show(index)) && !message.errorMessage;
  function blockView(block: Block, index: number) {
    if (!block) return null;
    const blockKey = `${key}|${index}`;
    const active = turn.active === blockKey;
    const pinned = pins.has(blockKey);
    const visible = show(index);
    const inspect = () => onInspect(blockKey);
    if (block.type === 'toolCall') {
      const lastChild = Object.entries(tools).findLast(([id, tool]) => id.startsWith(block.id + '/') && tool.running)?.[0];
      const pinnedId = [...pins].map(source => source.startsWith(`${key}|tool:`) ? source.split('|tool:')[1].split('|')[0] : undefined).findLast(id => id === block.id || id?.startsWith(block.id + '/'));
      return <div key={block.id} className="activity-item" data-activity-key={blockKey} hidden={!visible}>
        <ToolBlock id={block.id} name={block.name} args={block.arguments} raw={streaming ? argumentText[block.id] : undefined} tools={tools} busy={busy} sourceKey={key} visible={visible} showAll={expanded} activeId={active ? lastChild ?? block.id : pinned ? pinnedId ?? block.id : undefined} onInspect={inspect} />
      </div>;
    }
    return <div key={index} className={stepKeys.has(blockKey) ? 'activity-item' : 'answer-block'} data-activity-key={stepKeys.has(blockKey) ? blockKey : undefined} data-annotation-source={blockKey} hidden={!visible}>
      {block.type === 'thinking' ? visible && <div className={`reasoning-item${active ? ' live-reasoning' : ''}`} role="group" aria-label="Reasoning">
        <span className="reasoning-icon" title="Reasoning"><Icon name="brain" size={16} /></span>
        <Markdown text={block.thinking || (active ? 'Thinking…' : 'Thinking is not available for this response.')} streaming={active && busy} />
      </div> : <Markdown text={block.text} streaming={streaming} />}
    </div>;
  }
  return <article data-message data-message-key={key} data-position={position} data-folded={folded || undefined} className={`message ${message.role}${summaryOnly ? ' work-summary-only' : ''}`} aria-label={`${label} message`}>
    {header && (!busy || expanded) && <button type="button" className="work-log-toggle" aria-expanded={disclosed} onClick={event => onExpand(event.currentTarget)} title={disclosed ? 'Hide activity' : 'Show activity'}><span>Worked</span><span className="disclosure-chevron" style={{ transform: disclosed ? 'rotate(90deg)' : undefined }}><Icon name="chevron" size={12} /></span></button>}
    {message.edited && <div className="edited-label">Edited by you · branched copy</div>}
    {message.role === 'assistant' ? <>
      {message.content.map(blockView)}
      {(message.stopReason === 'error' || message.stopReason === 'aborted') && <p className="message-status">{message.errorMessage || (message.stopReason === 'aborted' ? 'Interrupted' : 'Pi could not complete this response.')}</p>}
    </> : message.role === 'bashExecution' ? <div data-annotation-source={`${key}|shell`}><Disclosure className={`tool-block ${message.exitCode ? 'tool-error' : ''}`} summary={<><Icon name="terminal" size={16} /><span className="tool-label">{message.cancelled ? 'Command interrupted' : message.exitCode ? 'Command failed' : 'Ran'}</span><span className="tool-hint command-hint">{message.command}</span><span className="disclosure-chevron"><Icon name="chevron" size={12} /></span></>}>{() => <pre className="tool-output">{message.output}</pre>}</Disclosure></div>
      : message.role === 'branchSummary' || message.role === 'compactionSummary' ? <div data-annotation-source={`${key}|summary`}><Disclosure className="thinking" summary={message.role === 'branchSummary' ? 'Branch summary' : 'Context compacted'}>{() => <Markdown text={message.summary} />}</Disclosure></div>
      : 'content' in message ? <div data-annotation-source={`${key}|content`}>{typeof message.content === 'string' ? <Markdown text={message.content} /> : message.content.map((block, index) => block.type === 'text' ? <Markdown key={index} text={block.text} /> : <ToolOutput key={index} content={[block]} />)}</div>
      : null}
    {message.role === 'user' && <div className="message-actions" data-selection-ignore><button type="button" aria-label="Rewrite message" title="Rewrite in a new branch" disabled={!canRewrite} onClick={() => onRewrite({ position, text: messageText(message) })}><Icon name="edit" size={15} /></button></div>}
    {finalText && <div className="message-actions assistant-actions" data-selection-ignore><CopyButton text={finalText} /></div>}
  </article>;
}, (previous, next) => previous.message === next.message && previous.position === next.position && previous.tools === next.tools && previous.argumentText === next.argumentText && previous.turn === next.turn && previous.expanded === next.expanded && previous.pins === next.pins && previous.busy === next.busy && previous.canRewrite === next.canRewrite);

export function Conversation({ transcript, cwd, history, onLoadEarlier, annotations = noAnnotations, annotationFocus, onAddAnnotation, canRewrite = false, onRewrite, onReadingChange, onAnnotationUnavailable }: {
  transcript: Transcript; cwd: string; history: HistoryPosition; onLoadEarlier: (before: string) => Promise<HistoryPage>;
  annotations?: Annotation[]; annotationFocus?: { id: string; request: number }; onAddAnnotation: (annotation: Annotation) => void;
  canRewrite?: boolean; onRewrite: (request: RewriteRequest) => void; onReadingChange: (atBottom: boolean) => void; onAnnotationUnavailable: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const sticking = useRef(true);
  const lastScroll = useRef(0);
  const restoredScrollTop = useRef<number | undefined>(undefined);
  const touchY = useRef<number | undefined>(undefined);
  const anchor = useRef<{ node: HTMLElement; top: number } | undefined>(undefined);
  const requested = useRef<string | undefined>(undefined);
  const membership = useRef(new Map<string, string>());
  const reading = useRef(onReadingChange); reading.current = onReadingChange;
  const [pages, setPages] = useState<HistoryPage[]>([]);
  const [loading, setLoading] = useState(false);
  const [readingEarlier, setReadingEarlier] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(new Set<string>());
  const [pins, setPins] = useState(new Set<string>());
  const before = pages.length ? pages[0].before : history.before;
  const offset = pages[0]?.offset ?? history.offset;
  const visible = useMemo(() => visibleMessages([...pages.flatMap(p => p.messages), ...transcript.messages]), [pages, transcript.messages]);
  const tools = useMemo(() => Object.fromEntries([...pages.flatMap(p => Object.entries(p.tools)), ...Object.entries(transcript.tools)]), [pages, transcript.tools]);
  const plan = useMemo(() => conversationTurns(visible, offset, tools, transcript.busy, membership.current), [visible, offset, tools, transcript.busy]);
  useLayoutEffect(() => { membership.current = plan.membership; }, [plan]);
  const current = plan.turns.at(-1);
  function rememberAnchor() {
    const top = scroller.current!.getBoundingClientRect().top;
    const node = [...inner.current!.querySelectorAll<HTMLElement>('[data-message]:not([data-folded])')].find(node => node.getBoundingClientRect().bottom > top);
    anchor.current = node ? { node, top: node.getBoundingClientRect().top - top } : undefined;
  }
  function restorePosition() {
    const element = scroller.current;
    if (!element) return;
    const previousTop = element.scrollTop;
    // A programmatic/user scroll can arrive between browser paint and React's
    // onScroll callback. Detect it before deciding whether to follow new output.
    if (Math.abs(previousTop - lastScroll.current) > 1) {
      const remaining = element.scrollHeight - previousTop - element.clientHeight;
      sticking.current = remaining < 80;
      if (!sticking.current) rememberAnchor();
    }
    const selection = window.getSelection();
    const selecting = selection && !selection.isCollapsed && selection.anchorNode && element.contains(selection.anchorNode);
    if (sticking.current && !selecting) element.scrollTop = element.scrollHeight;
    else if (anchor.current?.node.isConnected) element.scrollTop += anchor.current.node.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.current.top;
    if (Math.abs(element.scrollTop - previousTop) > .5) restoredScrollTop.current = element.scrollTop;
    const remaining = element.scrollHeight - element.scrollTop - element.clientHeight;
    reading.current(remaining < 2);
    lastScroll.current = element.scrollTop;
  }
  useLayoutEffect(restorePosition, [offset, transcript.messages, transcript.busy, expanded, pins]);
  useEffect(() => {
    const element = scroller.current!;
    element.scrollTop = element.scrollHeight; lastScroll.current = element.scrollTop;
    reading.current(true);
    const observer = new ResizeObserver(restorePosition);
    observer.observe(inner.current!); observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, []);
  const loadEarlier = useCallback(async () => {
    if (!scroller.current || !before || requested.current === before) return;
    requested.current = before; sticking.current = false; reading.current(false);
    rememberAnchor(); setReadingEarlier(true); setLoading(true); setError('');
    try {
      const page = await onLoadEarlier(before);
      if (!scroller.current) return;
      if (page.revision !== history.revision || page.offset + page.messages.length !== offset) throw new Error('The conversation changed. Reopen it to load earlier messages.');
      rememberAnchor(); setPages(previous => [page, ...previous]);
    } catch (error) { requested.current = undefined; setError(error instanceof Error ? error.message : String(error)); }
    finally { setLoading(false); }
  }, [before, history.revision, offset, onLoadEarlier]);
  useEffect(() => {
    if (!before || error || !readingEarlier) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void loadEarlier(); }, { root: scroller.current, rootMargin: '160px 0px 0px 0px' });
    observer.observe(sentinel.current!); return () => observer.disconnect();
  }, [before, error, readingEarlier, loadEarlier]);
  function inspect(sourceKey: string) {
    const key = sourceKey.split('|')[0];
    const index = visible.findIndex((message, index) => messageKey(message, offset + index) === key);
    const turn = plan.byMessage.get(index);
    if (!turn) return;
    // A deliberate text selection must remain stationary while output grows.
    if (window.getSelection()?.anchorNode && scroller.current?.contains(window.getSelection()!.anchorNode)) { sticking.current = false; rememberAnchor(); }
    const toolId = sourceKey.split('|tool:')[1]?.split('|')[0];
    const activityKey = toolId ? turn.steps.find(step => {
      const message = visible[step.message];
      const block = message.role === 'assistant' ? message.content[step.block] : undefined;
      return block?.type === 'toolCall' && (block.id === toolId || toolId.startsWith(block.id + '/'));
    })?.key : sourceKey;
    if (activityKey && turn.steps.some(step => step.key === activityKey)) {
      setPins(old => old.has(activityKey) && (!toolId || old.has(sourceKey)) ? old : new Set([...old, activityKey, ...(toolId ? [sourceKey] : [])]));
    }
  }
  function prepare(note: Annotation) {
    const key = note.sourceKey.split('|')[0];
    const article = inner.current?.querySelector<HTMLElement>(`[data-message-key="${CSS.escape(key)}"]`);
    if (!article) { if (before && !loading && !error) void loadEarlier(); return !before && !loading; }
    sticking.current = false; anchor.current = undefined; reading.current(false);
    inspect(note.sourceKey);
    const toolId = note.sourceKey.split('|tool:')[1]?.split('|')[0];
    for (const details of article.querySelectorAll<HTMLDetailsElement>('details')) {
      const id = details.dataset.toolId;
      if (toolId ? (id && (id === toolId || toolId.startsWith(id + '/'))) || details.classList.contains('tool-details') : details.closest('[data-annotation-source]')?.getAttribute('data-annotation-source') === note.sourceKey) details.open = true;
    }
    return true;
  }
  function toggleWork(turn: Turn, control: HTMLElement) {
    const element = scroller.current;
    // Expanding activity is an explicit reading action: keep its control in
    // place instead of treating the newly mounted content as live output.
    if (element) {
      sticking.current = false;
      restoredScrollTop.current = undefined;
      anchor.current = { node: control, top: control.getBoundingClientRect().top - element.getBoundingClientRect().top };
    }
    const close = expanded.has(turn.id) || turn.steps.some(step => pins.has(step.key));
    if (close) setPins(old => new Set([...old].filter(key => !turn.steps.some(step => step.key.split('|')[0] === key.split('|')[0]))));
    setExpanded(old => {
      const next = new Set(old);
      if (close) next.delete(turn.id); else next.add(turn.id);
      return next;
    });
  }
  return <div ref={scroller} className="conversation" tabIndex={0} aria-label="Conversation" onScroll={() => {
    const element = scroller.current!;
    // A delayed scroll event from our prepend/resize correction must not replace
    // the retained anchor after an intervening intrinsic-size change.
    if (restoredScrollTop.current !== undefined && Math.abs(element.scrollTop - restoredScrollTop.current) < 1) return;
    restoredScrollTop.current = undefined;
    sticking.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    reading.current(element.scrollHeight - element.scrollTop - element.clientHeight < 2);
    if (element.scrollTop < lastScroll.current) setReadingEarlier(true); else if (sticking.current) setReadingEarlier(false);
    lastScroll.current = element.scrollTop; rememberAnchor();
  }} onWheel={event => { if (!event.ctrlKey && event.deltaY < 0) { sticking.current = false; restoredScrollTop.current = undefined; setReadingEarlier(true); } }} onTouchStart={event => { touchY.current = event.touches[0]?.clientY; }} onTouchMove={event => { if (event.touches.length === 1 && touchY.current !== undefined && event.touches[0].clientY > touchY.current + 12) { sticking.current = false; restoredScrollTop.current = undefined; setReadingEarlier(true); } }} onKeyDown={event => { if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ['ArrowUp', 'PageUp', 'Home'].includes(event.key)) { sticking.current = false; restoredScrollTop.current = undefined; setReadingEarlier(true); } }}>
    <div className="conversation-inner" ref={inner}>
      {before && <div className={`history-loader${error ? ' history-error' : ''}`} ref={sentinel}>
        <button className="history-marker" type="button" aria-label={loading ? 'Loading earlier messages' : error ? 'Retry loading earlier messages' : 'Load earlier messages'} title={error || (loading ? 'Loading earlier messages' : 'Load earlier messages')} aria-busy={loading || undefined} disabled={loading} onClick={() => void loadEarlier()} />
        {error && <p className="sr-only" role="alert">{error}</p>}
      </div>}
      {!visible.length && <div className="empty"><h1>What will you build?</h1><span className="workspace-label" title={cwd}><Icon name="folder" size={17} />{cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd}</span></div>}
      {visible.map((message, index) => {
        const turn = plan.byMessage.get(index)!;
        return <MessageView key={messageKey(message, offset + index)} message={message} position={offset + index} tools={tools} argumentText={transcript.argumentText} turn={turn} expanded={expanded.has(turn.id)} pins={pins} busy={transcript.busy && turn === current} canRewrite={canRewrite} onExpand={control => toggleWork(turn, control)} onInspect={inspect} onRewrite={onRewrite} />;
      })}
      {transcript.busy && !current?.active && !transcript.messages.some(m => m.role === 'assistant' && m.stopReason === 'pending' && m.content.some(b => b.type === 'text' && b.text)) && <div className="live-status" role="status"><span className="activity-shimmer">{transcript.activity || 'Working'}</span></div>}
    </div>
    <Annotations root={scroller} annotations={annotations} focus={annotationFocus} onAdd={onAddAnnotation} onInspect={inspect} onPrepare={prepare} onUnavailable={onAnnotationUnavailable} />
  </div>;
}
