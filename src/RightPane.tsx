import { useEffect, useRef, useState } from 'react';
import type { Bookmark, ContextItem } from '../shared.ts';
import { copyText } from './CopyButton.tsx';
import { Icon } from './Icon.tsx';
import { Notes } from './Notes.tsx';

function ContextRow({ context, onRemove, onEdit }: {
  context: ContextItem; onRemove: (id: string) => void; onEdit: (id: string, text: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  function closeEditor() {
    setDraft(undefined);
    requestAnimationFrame(() => editButton.current?.focus());
  }
  return <li>{draft === undefined ? <>
    <span>{context.text}</span>
    <button ref={editButton} type="button" aria-label={`Edit context: ${context.text}`} title="Edit context" onClick={() => setDraft(context.text)}><Icon name="edit" size={14} /></button>
    <button type="button" aria-label={`Remove context: ${context.text}`} title="Remove context" onClick={() => onRemove(context.id)}><Icon name="close" size={13} /></button>
  </> : <form className="context-editor" onSubmit={async event => {
    event.preventDefault();
    const next = draft.trim();
    if (!next || saving) return;
    setSaving(true);
    try { if (next === context.text || await onEdit(context.id, next)) closeEditor(); }
    finally { setSaving(false); }
  }} onKeyDown={event => {
    if (event.key === 'Escape' && !saving) { event.preventDefault(); event.stopPropagation(); closeEditor(); }
  }}>
    <input aria-label="Context text" autoFocus maxLength={320} value={draft} disabled={saving} onChange={event => setDraft(event.currentTarget.value)} />
    <div className="context-editor-actions">
      <button type="button" disabled={saving} onClick={closeEditor}>Cancel</button>
      <button type="submit" disabled={saving || !draft.trim()}>Save</button>
    </div>
  </form>}</li>;
}

export function RightPane({ sessionId, contextEnabled, notePolishEnabled, contexts, bookmarks, onRemoveContext, onEditContext, onToggleBookmark, onOpenBookmark, onClose }: {
  sessionId?: string; contextEnabled: boolean; notePolishEnabled: boolean; contexts: ContextItem[]; bookmarks: Bookmark[];
  onRemoveContext: (id: string) => void; onEditContext: (id: string, text: string) => Promise<boolean>;
  onToggleBookmark: (bookmark: Bookmark) => void; onOpenBookmark: (bookmark: Bookmark) => void; onClose: () => void;
}) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'pending' | 'copied' | 'failed'>('idle');
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copyAttempt = useRef(0);
  useEffect(() => () => { copyAttempt.current++; clearTimeout(copyTimer.current); }, []);
  const copyContexts = async () => {
    const attempt = ++copyAttempt.current;
    clearTimeout(copyTimer.current);
    setCopyStatus('pending');
    try {
      await copyText(contexts.map(context => context.text).join('\n'));
      if (attempt !== copyAttempt.current) return;
      setCopyStatus('copied');
      copyTimer.current = setTimeout(() => setCopyStatus('idle'), 1200);
    } catch {
      if (attempt === copyAttempt.current) setCopyStatus('failed');
    }
  };
  return <aside className="right-pane" aria-label="Conversation details">
    <div className="right-pane-header"><button className="icon-button" type="button" aria-label="Close conversation details" title="Close details" onClick={onClose}><Icon name="panelRight" /></button><strong>Details</strong></div>
    <Notes sessionId={sessionId} autoPolish={notePolishEnabled} />
    <details className="right-pane-section" open>
      <summary><Icon name="bookmark" size={16} /><span>Bookmarks</span><span className="right-pane-count">{bookmarks.length || ''}</span><Icon name="chevron" size={12} /></summary>
      {bookmarks.length > 0 && <div className="right-pane-body">
        <ul className="bookmark-list">{bookmarks.map(bookmark => <li key={bookmark.id}>
          <button className="bookmark-target" type="button" title="Show in conversation" onClick={() => onOpenBookmark(bookmark)}><Icon name={bookmark.kind} size={14} />{bookmark.label}</button>
          <button type="button" aria-label={`Remove bookmark: ${bookmark.label}`} title="Remove bookmark" onClick={() => onToggleBookmark(bookmark)}><Icon name="bookmark" size={15} /></button>
        </li>)}</ul>
      </div>}
    </details>
    <details className="right-pane-section" open>
      <summary aria-description={contextEnabled ? undefined : 'Context is off.'}><Icon name="context" size={16} /><span>Context</span><span className="right-pane-count">{contexts.length || ''}</span><Icon name="chevron" size={12} /></summary>
      {contexts.length > 0 && <div className="right-pane-body">
        <button className="right-pane-copy" type="button" disabled={copyStatus === 'pending'} onClick={() => void copyContexts()}>
          {copyStatus === 'copied' ? 'Copied' : copyStatus === 'pending' ? 'Copying…' : copyStatus === 'failed' ? 'Retry copy' : 'Copy context'}
        </button>
        <span role="status" className="sr-only">{copyStatus === 'copied' ? 'Context copied.' : ''}</span>
        {copyStatus === 'failed' && <p className="right-pane-status" role="alert">Couldn’t copy context.</p>}
        <ul className="context-list">{contexts.map(context => <ContextRow key={`${sessionId}:${context.id}`} context={context} onRemove={onRemoveContext} onEdit={onEditContext} />)}</ul>
      </div>}
    </details>
  </aside>;
}
