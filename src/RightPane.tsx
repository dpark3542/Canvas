import { useEffect, useRef } from 'react';
import type { OutputSummary } from '../shared.ts';
import type { SearchDetail } from '../search.ts';
import { Outputs } from './Outputs.tsx';
import { Icon } from './Icon.tsx';
import { Notes } from './Notes.tsx';

export function RightPane({ sessionId, outputRevision, notePolishEnabled, onOpenOutput, searchFocus, onSearchFocusDone, onClose }: {
  sessionId?: string; outputRevision: number; notePolishEnabled: boolean;
  searchFocus?: SearchDetail; onSearchFocusDone: (found: boolean) => void;
  onOpenOutput: (output: OutputSummary, trigger: HTMLButtonElement) => void; onClose: () => void;
}) {
  const pane = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!searchFocus) return;
    const section = pane.current?.querySelector<HTMLDetailsElement>(`[data-detail-kind="${searchFocus.kind}"]`);
    const row = section?.querySelector<HTMLElement>(`[data-detail-id="${CSS.escape(searchFocus.id)}"]`);
    if (row && section) {
      section.open = true;
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    onSearchFocusDone(!!row);
  }, [searchFocus, onSearchFocusDone]);
  return <aside ref={pane} className="right-pane" aria-label="Conversation details">
    <div className="right-pane-header"><button className="icon-button" type="button" aria-label="Close conversation details" title="Close details" onClick={onClose}><Icon name="panelRight" /></button><strong>Details</strong></div>
    <Notes sessionId={sessionId} autoPolish={notePolishEnabled} />
    <Outputs sessionId={sessionId} revision={outputRevision} onOpen={onOpenOutput} />
  </aside>;
}
