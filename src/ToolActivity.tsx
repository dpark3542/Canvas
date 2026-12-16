import { code, type HighlightResult } from '@streamdown/code';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type Ref } from 'react';
import type { ToolExecution, Transcript } from '../shared.ts';
import { executionDuration, shellCommandLabel, toolArguments, toolDuration, toolPresentation, toolState, type ToolState } from './activity.ts';
import { Icon } from './Icon.tsx';
import { McpServerIcon } from './McpServerIcon.tsx';
import { copyText } from './CopyButton.tsx';
import { inlinePython } from './python-command.ts';
import { prettyToolJson } from './tool-json.ts';
import './tool-activity.css';

export function ToolOutput({ content, mcp }: { content: unknown; mcp?: boolean }) {
  if (!Array.isArray(content)) return null;
  return content.map((block, index) => {
    if (block?.type === 'text' && typeof block.text === 'string') {
      const json = mcp ? prettyToolJson(block.text) : undefined;
      return json !== undefined || (mcp && block.json)
        ? <ToolCode className="tool-output" key={index} source={json ?? block.text} language="json" />
        : <pre className="tool-output" key={index}>{block.text}</pre>;
    }
    if (block?.type === 'image' && /^image\/(png|jpeg|gif|webp|bmp)$/.test(block.mimeType)) return <span key={index} className="embedded-image-block"><img className="message-image" src={`data:${block.mimeType};base64,${block.data}`} alt="Codex attachment" loading="lazy" decoding="async" /></span>;
    return mcp ? <ToolCode className="tool-output" key={index} source={JSON.stringify(block, null, 2)} language="json" /> : null;
  });
}

export function ShellHeadline({ label, command, working, title }: { label: string; command: ReactNode; working?: boolean; title?: string }) {
  return <span className="shell-headline">
    <span className={`tool-label${working ? ' activity-shimmer' : ''}`}>{label}{command && ' '}</span>
    {command && <span className="tool-hint command-hint" title={title ?? (typeof command === 'string' ? command : undefined)}>{command}</span>}
  </span>;
}

// The work log and all its sublists share one vertical rhythm.
export function ActivityStack({ as: Stack = 'div', inset = false, className, ref, ...props }: ComponentPropsWithoutRef<'div'> & { as?: 'div' | 'section'; inset?: boolean; ref?: Ref<HTMLElement> }) {
  return <Stack {...props} ref={ref as Ref<HTMLDivElement>} className={['activity-stack', inset && 'activity-inset', className].filter(Boolean).join(' ')} />;
}

export function MotionExpand({ children, native = false }: { children: ReactNode; native?: boolean }) {
  return <div className="motion-expand" data-native={native || undefined}><div className="motion-expand-inner">{children}</div></div>;
}

type DisclosureProps = Omit<ComponentPropsWithoutRef<'details'>, 'children' | 'open' | 'onToggle'> & {
  summary: ReactNode; summaryClassName?: string; children: () => ReactNode; initialOpen?: boolean; autoOpen?: boolean; keepMounted?: boolean; onInspect?: () => void;
};
export function Disclosure({ summary, summaryClassName, children, initialOpen = false, autoOpen, keepMounted = false, onInspect, ...props }: DisclosureProps) {
  const [manual, setManual] = useState<boolean>();
  const open = manual ?? autoOpen ?? initialOpen;
  return <details {...props} open={open} data-markdown-block onToggle={event => {
    if (event.currentTarget.open === open) return;
    setManual(event.currentTarget.open);
    if (event.currentTarget.open) onInspect?.();
  }}><summary className={summaryClassName}>{summary}</summary>{(open || keepMounted) && <MotionExpand native>{children()}</MotionExpand>}</details>;
}

// Keep the historical tool glyph. Only a call seen working in this view
// swaps the spinner for a result, using the same fixed-size slot.
export function ToolStatusSymbol({ kind, state, server }: { kind: Parameters<typeof Icon>[0]['name']; state: ToolState; server?: string }) {
  const running = state === 'running' || state === 'pending';
  const [seenRunning, setSeenRunning] = useState(running);
  useLayoutEffect(() => { if (running) setSeenRunning(true); }, [running]);
  const glyph = server ? <McpServerIcon server={server} /> : <Icon name={kind} size={16} />;
  if (!running && !seenRunning) return <span className="tool-symbol">{glyph}</span>;
  return <span className="tool-symbol tool-status-symbol" data-symbol-state={state} aria-hidden="true">
    <span data-symbol="working"><Icon name="spinner" size={16} /></span>
    <span data-symbol="complete"><Icon name="check" size={16} /></span>
    <span data-symbol="error"><Icon name="close" size={16} /></span>
    <span data-symbol="incomplete">{glyph}</span>
  </span>;
}

function ToolCopy({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <button type="button" className="tool-copy" aria-label={status || label} title={status || label} onClick={() => {
    clearTimeout(timer.current);
    void copyText(text).then(() => setStatus('Copied'), () => setStatus('Copy failed')).finally(() => {
      timer.current = setTimeout(() => setStatus(''), 2000);
    });
  }}><Icon name={status === 'Copied' ? 'check' : 'copy'} size={14} /></button>;
}

type FilePatch = { path: string; diff?: string; kind?: string };

function filePatches(args: unknown): FilePatch[] {
  if (!args || typeof args !== 'object' || !('changes' in args) || !Array.isArray(args.changes)) return [];
  return args.changes.flatMap(change => {
    if (!change || typeof change.path !== 'string' || !change.path) return [];
    const kind = typeof change.kind === 'string' ? change.kind : change.kind?.type;
    return [{ path: change.path, diff: typeof change.diff === 'string' ? change.diff : undefined, kind }];
  });
}
function ToolFileDiff({ patches, source }: { patches: FilePatch[]; source?: string }) {
  return <div className="tool-card-section tool-file-diffs" role="region" aria-label="File changes" data-annotation-source={source ? `${source}|output` : undefined}>
    {patches.map(({ path, diff, kind }, index) => {
      const lines = diff?.replace(/\r\n/g, '\n').match(/[^\n]*\n|[^\n]+$/g) ?? [];
      const unified = lines.some((line, row) => /^(?:@@ |diff --git )/.test(line) || (line.startsWith('--- ') && lines[row + 1]?.startsWith('+++ ')));
      let inHunk = false;
      return <section className="tool-file-diff" key={`${path}:${index}`}>
        <div className="tool-file-path">{path}</div>
        {lines.length ? <pre className="tool-diff-lines">{lines.map((line, row) => {
          const meta = /^@@ /.test(line);
          if (meta) inHunk = true;
          const mode = !unified && kind === 'add' ? 'added' : !unified && kind === 'delete' ? 'removed'
            : inHunk && line.startsWith('+') ? 'added' : inHunk && line.startsWith('-') ? 'removed'
            : meta || /^(?:diff --git |index |--- |\+\+\+ )/.test(line) ? 'meta' : undefined;
          const marker = !unified && mode === 'added' ? '+' : !unified && mode === 'removed' ? '-' : '';
          return <span className="tool-diff-line" data-diff-line={mode} key={row}>{marker}{line}</span>;
        })}</pre> : <div className="tool-history-note">Diff not retained by Codex.</div>}
      </section>;
    })}
  </div>;
}

function ToolCode({ source, language, ...props }: { source: string; language: 'python' | 'json' } & ComponentPropsWithoutRef<'pre'>) {
  const [highlight, setHighlight] = useState<{ source: string; language: string; tokens: HighlightResult['tokens'] }>();
  useEffect(() => {
    if (source.length > 32_000) return;
    let active = true;
    const ready = ({ tokens }: HighlightResult) => {
      if (active && tokens.map(line => line.map(token => token.content).join('')).join('\n') === source) setHighlight({ source, language, tokens });
    };
    const result = code.highlight({ code: source, language, themes: code.getThemes() }, ready);
    if (result) ready(result);
    return () => { active = false; };
  }, [source, language]);
  return <pre {...props} data-language={language}><code>{highlight?.source === source && highlight.language === language ? highlight.tokens.map((line, row) => (
    <span key={row}>{row > 0 && '\n'}{line.map((token, index) => <span key={index} style={{ color: typeof token.htmlStyle === 'object' ? token.htmlStyle.color : token.color }}>{token.content}</span>)}</span>
  )) : source}</code></pre>;
}

function mcpOutput(details: unknown) {
  const native = (details as { type?: string; result?: { content?: unknown[]; structuredContent?: unknown }; error?: unknown } | undefined);
  if (native?.type !== 'mcpToolCall') return;
  const payload = native.result;
  if (!payload) return;
  const blocks = Array.isArray(payload.content) ? payload.content : [];
  if (payload.structuredContent === undefined) return blocks.length ? blocks : undefined;
  return [{ type: 'text', text: JSON.stringify(payload.structuredContent, null, 2), json: true }, ...blocks];
}

function ToolDetailCard({ command, args, raw, execution, state, busy, source, edit, mcp }: {
  command?: string; args: unknown; raw?: string; execution?: ToolExecution; state: ToolState; busy: boolean; source?: string; edit?: boolean; mcp?: boolean;
}) {
  const result = execution?.result;
  const contents = result?.content;
  const detail = result?.details;
  const patches = edit ? filePatches(args) : [];
  const showDiff = patches.some(patch => !!patch.diff);
  const renderedOutput = mcp ? mcpOutput(detail) : undefined;
  const hasOutput = !!renderedOutput?.length || !!contents?.some(block => block.type === 'image' || !!block.text);
  const copyable = command ? contents?.filter(block => block.type === 'text').map(block => block.text).join('\n') : undefined;
  const missingArguments = execution?.record && execution.record.arguments === undefined && args === undefined;
  const exitCode = command && detail && typeof detail === 'object' && 'exitCode' in detail && typeof detail.exitCode === 'number' ? detail.exitCode : undefined;
  const status = state === 'complete' ? 'Success' : state === 'error' ? (exitCode === undefined ? 'Failed' : `Exit code ${exitCode}`)
    : state === 'running' ? 'Running' : state === 'pending' ? 'Starting…' : 'Not completed';
  const script = command && inlinePython(command);
  const streamingArgs = raw !== undefined && !execution;
  const argsText = showDiff ? undefined : command ? shellCommandLabel(command) : streamingArgs ? raw || 'Preparing arguments…' : JSON.stringify(args, null, 2);
  const jsonArgs = !mcp || argsText === undefined ? undefined : streamingArgs ? prettyToolJson(argsText) : argsText;
  return <div className="tool-body tool-detail-card">
    {showDiff ? <ToolFileDiff patches={patches} source={source} /> : <>
    <div className="tool-card-section">
      <div className="tool-section-label">{script ? 'Python' : command ? 'Command' : 'Arguments'}</div>
      {missingArguments ? <p className="tool-history-note">Arguments not retained by Codex{execution.record?.argumentsBytes ? ` (${execution.record.argumentsBytes} bytes)` : ''}.</p>
        : <div className="tool-card-content">
          {script ? <ToolCode className="tool-arguments" data-annotation-source={source ? `${source}|arguments` : undefined} title={command} source={script} language="python" />
            : jsonArgs !== undefined ? <ToolCode className="tool-arguments" data-annotation-source={source ? `${source}|arguments` : undefined} source={jsonArgs} language="json" />
            : <pre className="tool-arguments" data-annotation-source={source ? `${source}|arguments` : undefined} title={command}>{argsText}</pre>}
          {command && <ToolCopy text={command} label="Copy command" />}
        </div>}
    </div>
    <div className="tool-card-section">
      <div className="tool-section-label">{result?.edited ? 'Edited output' : execution?.running && busy && hasOutput ? 'Live output' : 'Output'}</div>
      {hasOutput ? <div className="tool-card-content">
        <div className="tool-card-output" role="region" aria-label={command ? 'Command output' : 'Tool output'} data-annotation-source={source ? `${source}|output` : undefined}><ToolOutput content={renderedOutput ?? contents} mcp={mcp} /></div>
        {copyable && <ToolCopy text={copyable} label="Copy command output" />}
      </div> : <div className="tool-empty-output">
        {busy && (state === 'running' || state === 'pending') ? 'Waiting for output…' : execution?.record && !result ? 'Output not retained by Codex.' : 'No output'}
        {!result && execution?.record?.error && <pre data-annotation-source={source ? `${source}|error` : undefined}>{execution.record.error}</pre>}
      </div>}
    </div>
    </>}
    <div className="tool-card-status" data-status={state}>
      {state === 'complete' && <Icon name="check" size={13} />}{status}
    </div>
  </div>;
}

export function ToolCallDuration({ execution, state }: { execution?: ToolExecution; state: ToolState }) {
  if (state !== 'complete' && state !== 'error') return null;
  const duration = toolDuration(executionDuration(execution));
  return duration ? <span className="tool-meta" data-tool-duration>{duration}</span> : null;
}

export function ToolBlock({ id, name, args, raw, tools, busy, ancestors = [], sourceKey, activeId, showAll = false, embedded = false, onInspect }: {
  id: string; name: string; args: unknown; raw?: string; tools: Transcript['tools']; busy: boolean; ancestors?: string[];
  sourceKey?: string; activeId?: string; showAll?: boolean; embedded?: boolean; onInspect?: () => void;
}) {
  const execution = tools[id];
  const actual = toolArguments(args, execution);
  const state = toolState(execution, busy);
  const presentation = toolPresentation(name, actual, state);
  const children = Object.entries(tools).filter(([childId, child]) => child.parentToolCallId === id && childId !== id && !ancestors.includes(childId));
  const isActive = activeId === id || !!activeId?.startsWith(id + '/');
  const compactLive = !embedded && busy && isActive && !showAll && !ancestors.length;
  // A nested tool call is the actual latest action, not merely its root tool.
  const liveId = activeId?.startsWith(id + '/') ? activeId : id;
  const liveExecution = tools[liveId];
  const liveState = liveId === id ? state : toolState(liveExecution, busy);
  const livePresentation = liveId === id ? presentation : toolPresentation(liveExecution?.toolName ?? name, toolArguments(liveExecution?.args, liveExecution), liveState);
  const source = sourceKey ? `${sourceKey}|tool:${id}` : undefined;
  const nativeDetail = execution?.result?.details as { type?: string; server?: string; tool?: string } | undefined;
  const integrationName = execution?.group?.integration ?? (nativeDetail?.type === 'mcpToolCall' ? nativeDetail.server : undefined);
  const operation = integrationName ? nativeDetail?.tool ?? (name.startsWith(integrationName + '.') ? name.slice(integrationName.length + 1) : name) : name;
  const command = presentation.kind === 'command' ? presentation.target || undefined : undefined;
  const qualifiedName = integrationName ? `${integrationName} · ${operation}` : presentation.hint;
  const shownHint = integrationName ? <><span className="tool-name-compact">{operation}</span><span className="tool-name-full">{qualifiedName}</span></> : presentation.hint;
  const summary = <>
    <ToolStatusSymbol key={id} kind={presentation.icon} state={state} server={integrationName} />
    {presentation.kind === 'command'
      ? <ShellHeadline label={presentation.label} command={shownHint} working={presentation.working} title={qualifiedName} />
      : <><span className={`tool-label ${presentation.working ? 'activity-shimmer' : ''}`}>{presentation.label}</span>
        {presentation.hint && <span className="tool-hint" title={qualifiedName}>{shownHint}</span>}</>}
    {children.length > 0 && <span className="tool-meta">{children.length} sub-tool{children.length === 1 ? '' : 's'}</span>}
    <ToolCallDuration execution={execution} state={state} />
  </>;
  const body = () => <>
    <ToolDetailCard mcp={!!integrationName || nativeDetail?.type === 'mcpToolCall'} edit={presentation.kind === 'edit'} command={command} args={actual} raw={raw} execution={execution} state={state} busy={busy} source={source} />
    {children.length > 0 && <ActivityStack className="nested-tools" inset>{children.map(([childId, child]) => <ToolBlock key={childId} id={childId} name={child.toolName} args={child.args} tools={tools} busy={busy} ancestors={[...ancestors, id]} sourceKey={sourceKey} embedded />)}</ActivityStack>}
  </>;
  return <div className="tool-activity" data-annotation-source={source}>
    {compactLive ? <div className="live-tool" data-tool-id={liveId} data-tool-state={liveState}><ToolStatusSymbol key={liveId} kind={livePresentation.icon} state={liveState} server={liveExecution?.group?.integration ?? (liveId === id ? integrationName : undefined)} />{livePresentation.kind === 'command' ? <ShellHeadline label={livePresentation.label} command={livePresentation.hint} working={livePresentation.working} /> : <><span className={livePresentation.working ? 'activity-shimmer' : undefined}>{livePresentation.label}</span>{livePresentation.hint && <span className="tool-hint" title={livePresentation.hint}>{livePresentation.hint}</span>}</>}<ToolCallDuration execution={liveExecution} state={liveState} /></div> : embedded
      ? <div className="codex-nested-tool" data-tool-id={id} data-tool-state={state}><div className="activity-row">{summary}</div>{body()}</div>
      : <Disclosure className={`tool-block codex-tool-row ${state === 'error' ? 'tool-error' : ''}`} data-tool-id={id} data-tool-state={state} summaryClassName="activity-row" onInspect={onInspect} summary={summary}>{body}</Disclosure>}
  </div>;
}
