import { useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type Ref } from 'react';
import type { ToolExecution, Transcript } from '../shared.ts';
import { executionDuration, toolArguments, toolDuration, toolPresentation, toolState, type ToolState } from './activity.ts';
import { Icon } from './Icon.tsx';
import { McpServerIcon } from './McpServerIcon.tsx';
import { copyText } from './CopyButton.tsx';
import './tool-activity.css';

export function ToolOutput({ content }: { content: unknown }) {
  if (!Array.isArray(content)) return null;
  return content.map((block, index) => {
    if (block?.type === 'text') return <pre className="tool-output" key={index}>{block.text}</pre>;
    if (block?.type === 'image' && /^image\/(png|jpeg|gif|webp|bmp)$/.test(block.mimeType)) return <span key={index} className="embedded-image-block"><img className="message-image" src={`data:${block.mimeType};base64,${block.data}`} alt="Codex attachment" loading="lazy" decoding="async" /></span>;
    return null;
  });
}

// The work log and all its sublists share one vertical rhythm.
export function ActivityStack({ as: Stack = 'div', inset = false, className, ref, ...props }: ComponentPropsWithoutRef<'div'> & { as?: 'div' | 'section'; inset?: boolean; ref?: Ref<HTMLElement> }) {
  return <Stack {...props} ref={ref as Ref<HTMLDivElement>} className={['activity-stack', inset && 'activity-inset', className].filter(Boolean).join(' ')} />;
}

export function MotionExpand({ children, native = false }: { children: ReactNode; native?: boolean }) {
  return <div className="motion-expand" data-native={native || undefined}><div className="motion-expand-inner">{children}</div></div>;
}

type DisclosureProps = Omit<ComponentPropsWithoutRef<'details'>, 'children' | 'open' | 'onToggle'> & {
  summary: ReactNode; summaryClassName?: string; children: () => ReactNode; initialOpen?: boolean; autoOpen?: boolean; keepMounted?: boolean; suspended?: boolean; onInspect?: () => void;
};
export function Disclosure({ summary, summaryClassName, children, initialOpen = false, autoOpen, keepMounted = false, suspended = false, onInspect, ...props }: DisclosureProps) {
  const [manual, setManual] = useState<boolean>();
  const open = manual ?? autoOpen ?? initialOpen;
  return <details {...props} open={open} data-markdown-block onToggle={event => {
    if (event.currentTarget.open === open) return;
    setManual(event.currentTarget.open);
    if (event.currentTarget.open) onInspect?.();
  }}><summary className={summaryClassName}>{summary}</summary>{!suspended && (open || keepMounted) && <MotionExpand native>{children()}</MotionExpand>}</details>;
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

function ShellCard({ command, execution, state, busy, source }: {
  command: string; execution?: ToolExecution; state: ToolState; busy: boolean; source?: string;
}) {
  const output = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const contents = execution?.result?.content;
  const copyable = contents?.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
  const hasOutput = !!contents?.some(block => block.type === 'image' || !!block.text);
  useLayoutEffect(() => {
    if (follow.current && output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [contents]);
  const detail = execution?.result?.details;
  const exitCode = detail && typeof detail === 'object' && 'exitCode' in detail && typeof detail.exitCode === 'number' ? detail.exitCode : undefined;
  const status = state === 'complete' ? 'Success' : state === 'error' ? (exitCode === undefined ? 'Failed' : `Exit code ${exitCode}`)
    : state === 'running' ? 'Running' : state === 'pending' ? 'Starting…' : 'Not completed';
  return <div className="tool-body codex-shell-card">
    <div className="codex-shell-heading"><Icon name="terminal" size={14} /><span>Shell</span></div>
    <div className="codex-shell-command">
      <span aria-hidden="true">$</span>
      <pre className="tool-arguments" data-annotation-source={source ? `${source}|arguments` : undefined}>{command}</pre>
      <ToolCopy text={command} label="Copy command" />
    </div>
    {hasOutput ? <div className="codex-shell-output-row">
      <div className="codex-shell-output" ref={output} tabIndex={0} role="region" aria-label="Command output" data-annotation-source={source ? `${source}|output` : undefined} onScroll={event => {
        const el = event.currentTarget;
        follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 12;
      }}><ToolOutput content={contents} /></div>
      {copyable && <ToolCopy text={copyable} label="Copy command output" />}
    </div> : <p className="tool-empty-output">{busy && state === 'running' ? 'Waiting for output…' : execution?.record && !execution.result ? 'Output not retained by Codex.' : 'No output'}</p>}
    <div className="codex-shell-status" data-status={state}>
      {state === 'complete' && <Icon name="check" size={13} />}{status}
    </div>
  </div>;
}

export function ToolCallDuration({ execution, state }: { execution?: ToolExecution; state: ToolState }) {
  if (state !== 'complete' && state !== 'error') return null;
  const duration = toolDuration(executionDuration(execution));
  return duration ? <span className="tool-meta" data-tool-duration>{duration}</span> : null;
}

export function ToolBlock({ id, name, args, raw, tools, busy, ancestors = [], sourceKey, activeId, visible = true, showAll = false, onInspect }: {
  id: string; name: string; args: unknown; raw?: string; tools: Transcript['tools']; busy: boolean; ancestors?: string[];
  sourceKey?: string; activeId?: string; visible?: boolean; showAll?: boolean; onInspect?: () => void;
}) {
  const execution = tools[id];
  const actual = toolArguments(args, execution);
  const state = toolState(execution, busy);
  const presentation = toolPresentation(name, actual, state);
  const children = Object.entries(tools).filter(([childId, child]) => child.parentToolCallId === id && childId !== id && !ancestors.includes(childId));
  const autoOpen = activeId === id || !!activeId?.startsWith(id + '/');
  const compactLive = busy && autoOpen && !showAll && !ancestors.length;
  // A nested tool call is the actual latest action, not merely its root tool.
  const liveId = activeId?.startsWith(id + '/') ? activeId : id;
  const liveExecution = tools[liveId];
  const liveState = liveId === id ? state : toolState(liveExecution, busy);
  const livePresentation = liveId === id ? presentation : toolPresentation(liveExecution?.toolName ?? name, toolArguments(liveExecution?.args, liveExecution), liveState);
  const source = sourceKey ? `${sourceKey}|tool:${id}` : undefined;
  const nativeDetail = execution?.result?.details as { type?: string; server?: string; tool?: string } | undefined;
  const integrationName = execution?.group?.integration ?? (nativeDetail?.type === 'mcpToolCall' ? nativeDetail.server : undefined);
  const operation = integrationName ? nativeDetail?.tool ?? (name.startsWith(integrationName + '.') ? name.slice(integrationName.length + 1) : name) : name;
  const command = presentation.kind === 'command' ? presentation.target : '';
  const missingArguments = execution?.record && execution.record.arguments === undefined && actual === undefined;
  return <div className="tool-activity" hidden={!visible} data-annotation-source={source}>
    {compactLive ? <div className="live-tool" data-tool-id={liveId} data-tool-state={liveState}><ToolStatusSymbol key={liveId} kind={livePresentation.icon} state={liveState} server={liveExecution?.group?.integration ?? (liveId === id ? integrationName : undefined)} /><span className={livePresentation.working ? 'activity-shimmer' : undefined}>{livePresentation.label}</span>{livePresentation.hint && <span className={`tool-hint ${livePresentation.kind === 'command' ? 'command-hint' : ''}`} title={livePresentation.target}>{livePresentation.hint}</span>}<ToolCallDuration execution={liveExecution} state={liveState} /></div> : <Disclosure className={`tool-block codex-tool-row ${state === 'error' ? 'tool-error' : ''}`} data-tool-id={id} data-tool-state={state} summaryClassName="activity-row" autoOpen={autoOpen} suspended={!visible} onInspect={onInspect}
      summary={<>
        <ToolStatusSymbol key={id} kind={presentation.icon} state={state} server={integrationName} />
        <span className={`tool-label ${presentation.working ? 'activity-shimmer' : ''}`}>{presentation.label}</span>
        {presentation.hint && <span className={`tool-hint ${presentation.kind === 'command' ? 'command-hint' : ''}`} title={presentation.target}>{integrationName ? operation : presentation.hint}</span>}
        {children.length > 0 && <span className="tool-meta">{children.length} sub-tool{children.length === 1 ? '' : 's'}</span>}
        <ToolCallDuration execution={execution} state={state} />
        <span className="disclosure-chevron"><Icon name="chevron" size={12} /></span>
      </>}>
      {() => <>{command ? <ShellCard command={command} execution={execution} state={state} busy={busy} source={source} /> : <div className="tool-body codex-generic-tool-card">
        <div className="codex-tool-heading">{integrationName ? <McpServerIcon server={integrationName} size={14} /> : <Icon name={presentation.icon} size={14} />}<span>{integrationName ? `${integrationName} · ${operation}` : name}</span></div>
        <div className="tool-section-label">Arguments</div>
        {missingArguments ? <p className="tool-history-note">Arguments not retained by Codex{execution.record?.argumentsBytes ? ` (${execution.record.argumentsBytes} bytes)` : ''}.</p> : <pre className="tool-arguments" data-annotation-source={sourceKey ? `${sourceKey}|tool:${id}|arguments` : undefined}>{raw !== undefined && !execution ? raw || 'Preparing arguments…' : JSON.stringify(actual, null, 2)}</pre>}
        {execution?.result && <>
          <div className="tool-section-label">{execution.result.edited ? 'Edited output' : execution.running && busy ? 'Live output' : 'Output'}</div>
          <div data-annotation-source={sourceKey ? `${sourceKey}|tool:${id}|output` : undefined}><ToolOutput content={execution.result.content} /></div>
          {!execution.result.content.length && <p className="tool-empty-output">No output</p>}
        </>}
        {!execution?.result && execution?.record && <div className="tool-history-note"><p>Codex retained only this nested call’s metadata, not its full output.</p>{execution.record.error && <pre data-annotation-source={sourceKey ? `${sourceKey}|tool:${id}|error` : undefined}>{execution.record.error}</pre>}</div>}
        {execution?.result?.details !== undefined && <Disclosure className="tool-details" summary={<><span>Result details</span><span className="disclosure-chevron"><Icon name="chevron" size={11} /></span></>} onInspect={onInspect}>{() => <pre>{JSON.stringify(execution.result!.details, null, 2)}</pre>}</Disclosure>}
      </div>}
        {children.length > 0 && <ActivityStack className="nested-tools" inset>{children.map(([childId, child]) => <ToolBlock key={childId} id={childId} name={child.toolName} args={child.args} tools={tools} busy={busy} ancestors={[...ancestors, id]} sourceKey={sourceKey} activeId={activeId} visible={showAll || activeId === childId || !!activeId?.startsWith(childId + '/')} showAll={showAll} onInspect={onInspect} />)}</ActivityStack>}
      </>}
    </Disclosure>}
  </div>;
}
