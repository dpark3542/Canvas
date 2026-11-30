import { useState } from 'react';
import type { Bookmark, ContextItem } from '../shared.ts';
import { Icon } from './Icon.tsx';

function copy(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => {});
}

export function RightPane({ contexts, bookmarks, onRemoveContext, onToggleBookmark, onOpenBookmark, onClose }: {
  contexts: ContextItem[]; bookmarks: Bookmark[];
  onRemoveContext: (id: string) => void; onToggleBookmark: (bookmark: Bookmark) => void; onOpenBookmark: (bookmark: Bookmark) => void; onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyContexts = () => {
    copy(contexts.map(context => context.text).join('\n'));
    setCopied(true); window.setTimeout(() => setCopied(false), 1200);
  };
  return <aside className="right-pane" aria-label="Conversation details">
    <div className="right-pane-header"><strong>Details</strong><button className="icon-button" type="button" aria-label="Close conversation details" title="Close details" onClick={onClose}><Icon name="close" size={16} /></button></div>
    <details className="right-pane-section" open>
      <summary><Icon name="context" size={16} /><span>Context</span><span className="right-pane-count">{contexts.length || ''}</span><Icon name="chevron" size={12} /></summary>
      <div className="right-pane-body">
        {contexts.length ? <>
          <button className="right-pane-copy" type="button" onClick={copyContexts}>{copied ? 'Copied' : 'Copy context'}</button>
          <ul className="context-list">{contexts.map(context => <li key={context.id}><span>{context.text}</span><button type="button" aria-label={`Remove context: ${context.text}`} title="Remove context" onClick={() => onRemoveContext(context.id)}><Icon name="close" size={13} /></button></li>)}</ul>
        </> : <p className="right-pane-empty">Explicit constraints from your prompts appear here.</p>}
      </div>
    </details>
    <details className="right-pane-section" open>
      <summary><Icon name="bookmark" size={16} /><span>Bookmarks</span><span className="right-pane-count">{bookmarks.length || ''}</span><Icon name="chevron" size={12} /></summary>
      <div className="right-pane-body">
        {bookmarks.length ? <ul className="bookmark-list">{bookmarks.map(bookmark => <li key={bookmark.id}>
          <button className="bookmark-target" type="button" title="Show in conversation" onClick={() => onOpenBookmark(bookmark)}><Icon name={bookmark.kind === 'diagram' ? 'diagram' : 'code'} size={14} />{bookmark.label}</button>
          <button type="button" aria-label={`Remove bookmark: ${bookmark.label}`} title="Remove bookmark" onClick={() => onToggleBookmark(bookmark)}><Icon name="bookmark" size={15} /></button>
        </li>)}</ul> : <p className="right-pane-empty">Bookmark code blocks and diagrams from the conversation.</p>}
      </div>
    </details>
  </aside>;
}
