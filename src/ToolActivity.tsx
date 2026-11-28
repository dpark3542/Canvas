import { useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import type { Transcript } from '../shared.ts';
import { toolArguments, toolDuration, toolPresentation, toolPreview, toolState } from './activity.ts';
import { Icon } from './Icon.tsx';

export function ToolOutput({ content }: { content: unknown }) {
  if (!Array.isArray(content)) return null;
  return content.map((block, index) => {
    if (block?.type === 'text') return <pre className="tool-output" key={index}>{block.text}</pre>;
    if (block?.type === 'image' && /^image\/(png|jpeg|gif|webp|bmp)$/.test(block.mimeType)) return <img key={index} className="message-image" src={`data:${block.mimeType};base64,${block.data}`} alt="Pi attachment" />;
    return null;
  });
}

// Keep the native keyboard/disclosure behavior; expensive bodies stay unmounted.
// Exploration groups keep only their cheap, independently lazy child headers mounted.
type DisclosureProps = Omit<ComponentPropsWithoutRef<'details'>, 'children' | 'open' | 'onToggle'> & {
  summary: ReactNode; children: () => ReactNode; initialOpen?: boolean; keepMounted?: boolean;
};
export function Disclosure({ summary, children, initialOpen = false, keepMounted = false, ...props }: DisclosureProps) {
  const [open, setOpen] = useState(initialOpen);
  return <details {...props} open={open} data-markdown-block onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{summary}</summary>{(open || keepMounted) && children()}
  </details>;
}

export function ToolBlock({ id, name, args, raw, tools, busy, ancestors = [] }: {
  id: string; name: string; args: unknown; raw?: string; tools: Transcript['tools']; busy: boolean; ancestors?: string[];
}) {
  const execution = tools[id];
  const actual = toolArguments(args, execution);
  const state = toolState(execution, busy);
  const presentation = toolPresentation(name, actual, state);
  const duration = toolDuration(execution?.durationMs);
  const children = Object.entries(tools).filter(([childId, child]) => child.parentToolCallId === id && childId !== id && !ancestors.includes(childId));
  const preview = presentation.kind === 'command' || state === 'error' ? toolPreview(execution?.result?.content) : '';
  return <div className="tool-activity">
    <Disclosure className={`tool-block ${state === 'error' ? 'tool-error' : ''}`} data-tool-id={id} data-tool-state={state}
      summary={<>
        <span className="tool-symbol"><Icon name={presentation.icon} size={15} /></span>
        <span className={`tool-label ${presentation.working ? 'activity-shimmer' : ''}`}>{presentation.label}</span>
        {presentation.hint && <span className={`tool-hint ${presentation.kind === 'command' ? 'command-hint' : ''}`} title={presentation.target}>{presentation.hint}</span>}
        {children.length > 0 && <span className="tool-meta">{children.length} sub-tool{children.length === 1 ? '' : 's'}</span>}
        {duration && <span className="tool-meta">{duration}</span>}
        <span className="disclosure-chevron"><Icon name="chevron" size={12} /></span>
      </>}>
      {() => <div className="tool-body">
        <div className="tool-section-label">{name} · Arguments</div>
        <pre className="tool-arguments">{raw !== undefined && !execution ? raw || 'Preparing arguments…' : JSON.stringify(actual, null, 2)}</pre>
        {execution?.result && <>
          <div className="tool-section-label">{execution.running && busy ? 'Live output' : 'Output'}</div>
          <ToolOutput content={execution.result.content} />
          {!execution.result.content.length && <p className="tool-empty-output">No output</p>}
        </>}
        {execution?.result?.details !== undefined && <Disclosure className="tool-details" summary={<><span>Result details</span><span className="disclosure-chevron"><Icon name="chevron" size={11} /></span></>}>{() => <pre>{JSON.stringify(execution.result!.details, null, 2)}</pre>}</Disclosure>}
        {children.length > 0 && <div className="nested-tools">{children.map(([childId, child]) => <ToolBlock key={childId} id={childId} name={child.toolName} args={child.args} tools={tools} busy={busy} ancestors={[...ancestors, id]} />)}</div>}
      </div>}
    </Disclosure>
    {preview && <pre className={`tool-preview ${state === 'error' ? 'preview-error' : ''}`} aria-label="Output preview">{preview}</pre>}
  </div>;
}
