import { useEffect, useRef } from 'react';
import type { SearchDetail } from '../search.ts';
import type { Bookmark } from '../shared.ts';
import { Icon } from './Icon.tsx';
import { Notes } from './Notes.tsx';

export function RightPane({ sessionId, notePolishEnabled, bookmarks, onToggleBookmark, onOpenBookmark, searchFocus, onSearchFocusDone, onClose }: {
  sessionId?: string; notePolishEnabled: boolean; bookmarks: Bookmark[];
  searchFocus?: SearchDetail; onSearchFocusDone: (found: boolean) => void;
  onToggleBookmark: (bookmark: Bookmark) => void; onOpenBookmark: (bookmark: Bookmark) => void; onClose: () => void;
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
    <details className="right-pane-section" data-detail-kind="bookmark" open>
      <summary><Icon name="bookmark" size={16} /><span>Bookmarks</span><span className="right-pane-count">{bookmarks.length || ''}</span><Icon name="chevron" size={12} /></summary>
      {bookmarks.length > 0 && <div className="right-pane-body">
        <ul className="bookmark-list">{bookmarks.map(bookmark => <li key={bookmark.id} data-detail-id={bookmark.id} tabIndex={-1}>
          <button className="bookmark-target" type="button" title="Show in conversation" onClick={() => onOpenBookmark(bookmark)}><Icon name={bookmark.kind} size={14} />{bookmark.label}</button>
          <button type="button" aria-label={`Remove bookmark: ${bookmark.label}`} title="Remove bookmark" onClick={() => onToggleBookmark(bookmark)}><Icon name="bookmark" size={15} /></button>
        </li>)}</ul>
      </div>}
    </details>
  </aside>;
}
