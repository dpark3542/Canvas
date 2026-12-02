import { useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import type { Transcript } from '../shared.ts';
import { executionDuration, toolArguments, toolDuration, toolPresentation, toolState } from './activity.ts';
import { Icon } from './Icon.tsx';

export function ToolOutput({ content }: { content: unknown }) {
  if (!Array.isArray(content)) return null;
  return content.map((block, index) => {
    if (block?.type === 'text') return <pre className="tool-output" key={index}>{block.text}</pre>;
    if (block?.type === 'image' && /^image\/(png|jpeg|gif|webp|bmp)$/.test(block.mimeType)) return <img key={index} className="message-image" src={`data:${block.mimeType};base64,${block.data}`} alt="Codex attachment" loading="lazy" decoding="async" />;
    return null;
  });
}

type DisclosureProps = Omit<ComponentPropsWithoutRef<'details'>, 'children' | 'open' | 'onToggle'> & {
  summary: ReactNode; children: () => ReactNode; initialOpen?: boolean; autoOpen?: boolean; keepMounted?: boolean; suspended?: boolean; onInspect?: () => void;
};
export function Disclosure({ summary, children, initialOpen = false, autoOpen, keepMounted = false, suspended = false, onInspect, ...props }: DisclosureProps) {
  const [manual, setManual] = useState<boolean>();
  const open = manual ?? autoOpen ?? initialOpen;
  return <details {...props} open={open} data-markdown-block onToggle={event => {
    if (event.currentTarget.open === open) return;
    setManual(event.currentTarget.open);
    if (event.currentTarget.open) onInspect?.();
  }}><summary>{summary}</summary>{!suspended && (open || keepMounted) && children()}</details>;
}

export function ToolBlock({ id, name, args, raw, tools, busy, ancestors = [], sourceKey, activeId, visible = true, showAll = false, onInspect }: {
  id: string; name: string; args: unknown; raw?: string; tools: Transcript['tools']; busy: boolean; ancestors?: string[];
  sourceKey?: string; activeId?: string; visible?: boolean; showAll?: boolean; onInspect?: () => void;
}) {
  const execution = tools[id];
  const actual = toolArguments(args, execution);
  const state = toolState(execution, busy);
  const presentation = toolPresentation(name, actual, state);
  const duration = toolDuration(executionDuration(execution));
  const children = Object.entries(tools).filter(([childId, child]) => child.parentToolCallId === id && childId !== id && !ancestors.includes(childId));
  const autoOpen = activeId === id || !!activeId?.startsWith(id + '/');
  const compactLive = busy && autoOpen && !showAll && !ancestors.length;
  // A nested tool call is the actual latest action, not merely its root tool.
  const liveId = activeId?.startsWith(id + '/') ? activeId : id;
  const liveExecution = tools[liveId];
  const liveState = liveId === id ? state : toolState(liveExecution, busy);
  const livePresentation = liveId === id ? presentation : toolPresentation(liveExecution?.toolName ?? name, toolArguments(liveExecution?.args, liveExecution), liveState);
  const missingArguments = execution?.record && execution.record.arguments === undefined && actual === undefined;
  return <div className="tool-activity" hidden={!visible} data-annotation-source={sourceKey ? `${sourceKey}|tool:${id}` : undefined}>
    {compactLive ? <div className="live-tool" data-tool-id={liveId} data-tool-state={liveState}><span className="tool-symbol"><Icon name={livePresentation.icon} size={16} /></span><span className={livePresentation.working ? 'activity-shimmer' : undefined}>{livePresentation.label}</span>{livePresentation.hint && <span className={`tool-hint ${livePresentation.kind === 'command' ? 'command-hint' : ''}`} title={livePresentation.target}>{livePresentation.hint}</span>}</div> : <Disclosure className={`tool-block ${state === 'error' ? 'tool-error' : ''}`} data-tool-id={id} data-tool-state={state} autoOpen={autoOpen} suspended={!visible} onInspect={onInspect}
      summary={<>
        <span className="tool-symbol"><Icon name={presentation.icon} size={16} /></span>
        <span className={`tool-label ${presentation.working ? 'activity-shimmer' : ''}`}>{presentation.label}</span>
        {presentation.hint && <span className={`tool-hint ${presentation.kind === 'command' ? 'command-hint' : ''}`} title={presentation.target}>{presentation.hint}</span>}
        {children.length > 0 && <span className="tool-meta">{children.length} sub-tool{children.length === 1 ? '' : 's'}</span>}
        {duration && <span className="tool-meta">{duration}</span>}
        <span className="disclosure-chevron"><Icon name="chevron" size={12} /></span>
      </>}>
      {() => <div className="tool-body">
        <div className="tool-section-label">{name} · Arguments</div>
        {missingArguments ? <p className="tool-history-note">Arguments not retained by Codex{execution.record?.argumentsBytes ? ` (${execution.record.argumentsBytes} bytes)` : ''}.</p> : <pre className="tool-arguments" data-annotation-source={sourceKey ? `${sourceKey}|tool:${id}|arguments` : undefined}>{raw !== undefined && !execution ? raw || 'Preparing arguments…' : JSON.stringify(actual, null, 2)}</pre>}
        {execution?.result && <>
          <div className="tool-section-label">{execution.result.edited ? 'Edited output' : execution.running && busy ? 'Live output' : 'Output'}</div>
          <div data-annotation-source={sourceKey ? `${sourceKey}|tool:${id}|output` : undefined}><ToolOutput content={execution.result.content} /></div>
          {!execution.result.content.length && <p className="tool-empty-output">No output</p>}
        </>}
        {!execution?.result && execution?.record && <div className="tool-history-note"><p>Codex retained only this nested call’s metadata, not its full output.</p>{execution.record.error && <pre data-annotation-source={sourceKey ? `${sourceKey}|tool:${id}|error` : undefined}>{execution.record.error}</pre>}</div>}
        {execution?.result?.details !== undefined && <Disclosure className="tool-details" summary={<><span>Result details</span><span className="disclosure-chevron"><Icon name="chevron" size={11} /></span></>} onInspect={onInspect}>{() => <pre>{JSON.stringify(execution.result!.details, null, 2)}</pre>}</Disclosure>}
        {children.length > 0 && <div className="nested-tools">{children.map(([childId, child]) => <ToolBlock key={childId} id={childId} name={child.toolName} args={child.args} tools={tools} busy={busy} ancestors={[...ancestors, id]} sourceKey={sourceKey} activeId={activeId} visible={showAll || activeId === childId || !!activeId?.startsWith(childId + '/')} showAll={showAll} onInspect={onInspect} />)}</div>}
      </div>}
    </Disclosure>}
  </div>;
}
