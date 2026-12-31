import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { OutputSummary, SessionOutput } from '../shared.ts';
import { focusOutput, outputSelector } from './box-focus.ts';
import { Icon } from './Icon.tsx';
import { LocalFileLinkScope, Markdown } from './Conversation.tsx';

export function Outputs({ sessionId, revision, onOpen }: { sessionId?: string; revision: number; onOpen: (output: OutputSummary, trigger: HTMLButtonElement) => void }) {
  const [outputs, setOutputs] = useState<OutputSummary[]>([]);
  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    void fetch('/api/outputs?' + new URLSearchParams({ session: sessionId }), { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Outputs not available.');
        const next = await response.json() as OutputSummary[];
        if (!controller.signal.aborted) setOutputs(next);
      }).catch(() => { if (!controller.signal.aborted) setOutputs([]); });
    return () => controller.abort();
  }, [sessionId, revision]);
  return <details className="right-pane-section" open>
    <summary><Icon name="file" size={16} /><span>Outputs</span><span className="right-pane-count">{outputs.length || ''}</span><Icon name="chevron" size={12} /></summary>
    <div className="right-pane-body">
      <ul className="output-list" aria-label="Outputs">{outputs.map(output => <li key={output.id}>
        <button type="button" className="output-row" data-output-kind={output.kind} title={output.label} aria-haspopup="dialog" onClick={event => onOpen(output, event.currentTarget)}>
          <Icon name={output.kind} size={16} /><span className="output-row-label">{output.label}</span><span className="output-row-type">{output.type}</span>
        </button>
      </li>)}</ul>
    </div>
  </details>;
}

// Render only the explicitly selected artifact, with the normal Markdown,
// media and fullscreen implementations. No transcript pagination or scroll.
export function IndexedOutput({ output, sessionId, trigger, cwd, sshHost, onClose, onError }: { output: SessionOutput; sessionId: string; trigger: HTMLElement; cwd: string; sshHost?: string; onClose: (id: string) => void; onError: (id: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current!;
    let opened = false;
    let frame = 0;
    const observer = new MutationObserver(schedule);
    function schedule() { if (!opened && !frame) frame = requestAnimationFrame(open); }
    function open() {
      frame = 0;
      const box = element.querySelector<HTMLElement>(outputSelector);
      if (!box || opened) return;
      // Ensure the chosen node is the root artifact, not an image inside a table.
      opened = true;
      observer.disconnect();
      clearTimeout(timeout);
      focusOutput(box, trigger, () => onClose(output.id));
    }
    const timeout = setTimeout(() => { if (!opened) onError(output.id); }, 10_000);
    observer.observe(element, { subtree: true, childList: true });
    schedule();
    return () => { observer.disconnect(); clearTimeout(timeout); cancelAnimationFrame(frame); };
  }, [output, trigger, onClose, onError]);
  return <div ref={host} className="indexed-output-host answer-block"><LocalFileLinkScope.Provider value={{ cwd, sshHost }}><Markdown text={output.source} imageSession={output.media ? sessionId : undefined} eagerImages /></LocalFileLinkScope.Provider></div>;
}
