import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Streamdown } from 'streamdown';
import { code } from '@streamdown/code';
import { createMathPlugin } from '@streamdown/math';
import { createMermaidPlugin } from '@streamdown/mermaid';
import 'katex/dist/katex.min.css';
import { visibleMessages, type Assistant, type Block, type HistoryPage, type HistoryPosition, type Message, type Transcript, type ToolExecution } from '../shared.ts';
import { activityParts, explorationSummary } from './activity.ts';
import { Disclosure, ToolBlock, ToolOutput } from './ToolActivity.tsx';
import { Icon } from './Icon.tsx';

const mermaidConfig = { securityLevel: 'strict' as const, startOnLoad: false, fontFamily: '-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif' };
const plugins = { code, math: createMathPlugin({ singleDollarTextMath: true }), mermaid: createMermaidPlugin({ config: mermaidConfig }) };
const mermaidOptions = { config: mermaidConfig };
export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return <Streamdown className="markdown" plugins={plugins} mermaid={mermaidOptions} mode="streaming" isAnimating={streaming} controls={false} lineNumbers={false} skipHtml>{text}</Streamdown>;
});
function Thinking({ block, streaming }: { block: Extract<Block, { type: 'thinking' }>; streaming: boolean }) {
  return <Disclosure className="thinking" summary={<><span className={streaming ? 'activity-shimmer' : undefined}>{streaming ? 'Thinking' : 'Thought'}</span><span className="disclosure-chevron"><Icon name="chevron" size={12} /></span></>}>
    {() => <Markdown text={block.thinking || 'Thinking is not available for this response.'} streaming={streaming} />}
  </Disclosure>;
}
function Exploration({ blocks, tools, busy, argumentText, streaming }: {
  blocks: Block[]; tools: Transcript['tools']; busy: boolean; argumentText: Transcript['argumentText']; streaming: boolean;
}) {
  const summary = explorationSummary(blocks, tools, busy);
  return <Disclosure className="activity-group" data-working={summary.working} initialOpen={summary.working} keepMounted summary={<>
    <span className={summary.working ? 'activity-shimmer' : undefined}>{summary.label}</span>
    <span className="activity-count">{summary.hint}</span>
    {summary.failed > 0 && <span className="activity-error">{summary.failed} failed</span>}
    <span className="disclosure-chevron"><Icon name="chevron" size={12} /></span>
  </>}>
    {() => <div className="activity-children">{blocks.map((block, index) => block.type === 'toolCall'
      ? <ToolBlock key={block.id} id={block.id} name={block.name} args={block.arguments} raw={streaming ? argumentText[block.id] : undefined} tools={tools} busy={busy} />
      : block.type === 'thinking' ? <Thinking key={`thinking:${index}`} block={block} streaming={streaming && blocks.at(-1) === block} /> : null)}</div>}
  </Disclosure>;
}
function AssistantContent({ message, tools, argumentText, busy }: { message: Assistant; tools: Transcript['tools']; argumentText: Transcript['argumentText']; busy: boolean }) {
  const streaming = busy && message.stopReason === 'pending';
  return activityParts(message.content).map(part => {
    if (part.type === 'exploration') return <Exploration key={`activity:${part.index}`} blocks={part.blocks} tools={tools} argumentText={argumentText} busy={busy} streaming={streaming} />;
    const block = part.block;
    if (block.type === 'text') return <Markdown key={part.index} text={block.text} streaming={streaming} />;
    if (block.type === 'thinking') return <Thinking key={part.index} block={block} streaming={streaming && message.content.at(-1) === block} />;
    return <ToolBlock key={block.id} id={block.id} name={block.name} args={block.arguments} raw={streaming ? argumentText[block.id] : undefined} tools={tools} busy={busy} />;
  });
}
const MessageView = memo(function MessageView({ message, tools, argumentText, busy }: { message: Message; tools: Record<string, ToolExecution>; argumentText: Record<string, string>; busy: boolean }) {
  if (message.role === 'system' || (message.role === 'custom' && !message.display)) return null;
  const label = message.role === 'user' ? 'You' : message.role === 'assistant' ? 'Pi' : message.role;
  return <article data-message className={`message ${message.role}`} aria-label={`${label} message`}>
    {message.role === 'assistant' ? <>
      <AssistantContent message={message} tools={tools} argumentText={argumentText} busy={busy} />
      {(message.stopReason === 'error' || message.stopReason === 'aborted') && <p className="message-status">{message.errorMessage || (message.stopReason === 'aborted' ? 'Interrupted' : 'Pi could not complete this response.')}</p>}
    </> : message.role === 'bashExecution' ? <Disclosure className="tool-block" summary={<><Icon name="terminal" size={15} /><span>Ran</span><span className="tool-hint command-hint">{message.command}</span><span className="disclosure-chevron"><Icon name="chevron" size={12} /></span></>}>{() => <pre className="tool-output">{message.output}</pre>}</Disclosure>
      : message.role === 'branchSummary' || message.role === 'compactionSummary' ? <Disclosure className="thinking" summary={message.role === 'branchSummary' ? 'Branch summary' : 'Context compacted'}>{() => <Markdown text={message.summary} />}</Disclosure>
      : 'content' in message ? <>
        {typeof message.content === 'string' ? <Markdown text={message.content} /> : message.content.map((block, index) => block.type === 'text' ? <Markdown key={index} text={block.text} /> : <ToolOutput key={index} content={[block]} />)}
      </> : <pre>{JSON.stringify(message, null, 2)}</pre>}
  </article>;
});

export function Conversation({ transcript, cwd, history, onLoadEarlier }: {
  transcript: Transcript; cwd: string; history: HistoryPosition; onLoadEarlier: (before: string) => Promise<HistoryPage>;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const sticking = useRef(true);
  const lastScroll = useRef(0);
  const touchY = useRef<number | undefined>(undefined);
  const anchor = useRef<{ node: HTMLElement; top: number } | undefined>(undefined);
  const requested = useRef<string | undefined>(undefined);
  const [pages, setPages] = useState<HistoryPage[]>([]);
  const [loading, setLoading] = useState(false);
  const [readingEarlier, setReadingEarlier] = useState(false);
  const [error, setError] = useState('');
  const before = pages.length ? pages[0].before : history.before;
  const offset = pages[0]?.offset ?? history.offset;
  const visible = useMemo(() => visibleMessages([...pages.flatMap(p => p.messages), ...transcript.messages]), [pages, transcript.messages]);
  const tools = useMemo(() => Object.fromEntries([...pages.flatMap(p => Object.entries(p.tools)), ...Object.entries(transcript.tools)]), [pages, transcript.tools]);
  const turnStart = visible.findLastIndex(message => message.role === 'user');

  function rememberAnchor() {
    const element = scroller.current!;
    const top = element.getBoundingClientRect().top;
    const node = [...inner.current!.querySelectorAll<HTMLElement>('[data-message]')].find(node => node.getBoundingClientRect().bottom > top);
    anchor.current = node ? { node, top: node.getBoundingClientRect().top - top } : undefined;
  }
  function restorePosition() {
    const element = scroller.current;
    if (!element) return;
    const selection = window.getSelection();
    const selecting = selection && !selection.isCollapsed && selection.anchorNode && element.contains(selection.anchorNode);
    if (sticking.current && !selecting) element.scrollTop = element.scrollHeight;
    else if (anchor.current?.node.isConnected) {
      element.scrollTop += anchor.current.node.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.current.top;
    }
    lastScroll.current = element.scrollTop;
  }
  // Stable message keys retain Selection/Range and disclosure state while prepending.
  useLayoutEffect(restorePosition, [offset]);
  useEffect(() => {
    // Also preserve the anchor when an older Mermaid diagram/image finishes rendering.
    const observer = new ResizeObserver(restorePosition);
    observer.observe(inner.current!);
    observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, []);
  const loadEarlier = useCallback(async () => {
    if (!scroller.current || !before || requested.current === before) return;
    requested.current = before;
    sticking.current = false;
    rememberAnchor();
    setReadingEarlier(true); setLoading(true); setError('');
    try {
      const page = await onLoadEarlier(before);
      if (!scroller.current) return; // A switch/reconnect may have unmounted this view.
      if (page.revision !== history.revision || page.offset + page.messages.length !== offset) throw new Error('The conversation changed. Reopen it to load earlier messages.');
      rememberAnchor();
      setPages(previous => [page, ...previous]);
    } catch (error) {
      requested.current = undefined;
      setError(error instanceof Error ? error.message : String(error));
    } finally { setLoading(false); }
  }, [before, history.revision, offset, onLoadEarlier]);
  useEffect(() => {
    // A short recent chunk must not immediately pull in an oversized older message.
    if (!before || error || !readingEarlier) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadEarlier();
    }, { root: scroller.current, rootMargin: '160px 0px 0px 0px' });
    observer.observe(sentinel.current!);
    return () => observer.disconnect();
  }, [before, error, readingEarlier, loadEarlier]);

  return <div ref={scroller} className="conversation" tabIndex={0} aria-label="Conversation" onScroll={() => {
    const el = scroller.current;
    if (!el) return;
    sticking.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (el.scrollTop < lastScroll.current) setReadingEarlier(true);
    else if (sticking.current) setReadingEarlier(false);
    lastScroll.current = el.scrollTop;
    rememberAnchor();
  }} onWheel={event => { if (!event.ctrlKey && event.deltaY < 0) setReadingEarlier(true); }}
    onTouchStart={event => { touchY.current = event.touches[0]?.clientY; }}
    onTouchMove={event => { if (event.touches.length === 1 && touchY.current !== undefined && event.touches[0].clientY > touchY.current + 12) setReadingEarlier(true); }}
    onKeyDown={event => { if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && ['ArrowUp', 'PageUp', 'Home'].includes(event.key)) setReadingEarlier(true); }}
  ><div className="conversation-inner" ref={inner}>
    {before && <div className="history-loader" ref={sentinel}>
      <button disabled={loading} onClick={() => void loadEarlier()}>{loading ? 'Loading earlier messages…' : error ? 'Retry loading earlier messages' : 'Load earlier messages'}</button>
      {error && <p role="alert">{error}</p>}
    </div>}
    {!visible.length && <div className="empty"><h1>What will you build?</h1><span className="workspace-label" title={cwd}><Icon name="folder" size={16} />{cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd}</span></div>}
    {visible.map((message, index) => <MessageView key={`${message.role}:${message.timestamp}:${offset + index}`} message={message} tools={tools} argumentText={transcript.argumentText} busy={transcript.busy && index > turnStart} />)}
  </div></div>;
}
