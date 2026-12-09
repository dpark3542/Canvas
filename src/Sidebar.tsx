import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import type { Folder, Metadata, Preferences, SessionItem } from '../shared.ts';
import { UNSORTED, dropFolder, folderAncestors, folderChildren, relocateFolder } from '../folders.ts';
import { Icon } from './Icon.tsx';
import { shortcuts } from './shortcuts.ts';

const sessionDragType = 'application/x-canvas-codex-session';
const folderDragType = 'application/x-canvas-codex-folder';
export function sessionTitle(session: Pick<SessionItem, 'name' | 'firstMessage'>) {
  return session.name || session.firstMessage.split('\n').find(line => line.trim())?.slice(0, 100) || 'New chat';
}
function closeMenu(target: HTMLElement) { target.closest('details')?.removeAttribute('open'); }
function positionMenu(menu: HTMLDetailsElement) {
  if (!menu.open) return;
  const summary = menu.querySelector('summary')!.getBoundingClientRect();
  const panel = menu.querySelector<HTMLElement>('.menu-panel')!;
  panel.style.left = `${Math.max(8, Math.min(summary.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(summary.bottom + 4, window.innerHeight - panel.offsetHeight - 8))}px`;
}

export function Sidebar({ metadata, autoUpdateAvailable, sessions, active, working, pending, usage, onNew, onResume, onRename, onArchiveChat, onDeleteChat, onNewFolder, onRenameFolder, onDeleteFolder, onSave, onClose }: {
  metadata: Metadata; autoUpdateAvailable?: boolean; sessions: SessionItem[]; active?: string; working: Set<string>; pending: boolean; usage?: string[];
  onNew: () => void; onResume: (path: string) => void; onRename: (session: SessionItem) => void;
  onArchiveChat: (session: SessionItem) => void;
  onDeleteChat: (session: SessionItem) => void; onDeleteFolder: (folder: Folder) => void;
  onNewFolder: () => void; onRenameFolder: (folder: Folder) => void; onSave: (value: Preferences) => void; onClose: () => void;
}) {
  const sidebar = useRef<HTMLElement>(null);
  const contextEnabled = metadata.contextEnabled === true;
  const notePolishEnabled = metadata.notePolishEnabled === true;
  const autoUpdateEnabled = metadata.autoUpdateEnabled !== false;
  const [dragged, setDragged] = useState<string>();
  const [draggedFolder, setDraggedFolder] = useState<string>();
  const [dropTarget, setDropTarget] = useState<string>();
  const [rootTarget, setRootTarget] = useState(false);
  const [folderTarget, setFolderTarget] = useState<{ id: string; position: 'before' | 'inside' | 'after' }>();
  useEffect(() => {
    const close = (event: Event) => {
      for (const menu of sidebar.current?.querySelectorAll('details[open]') ?? []) {
        if (menu.classList.contains('sidebar-settings') && event instanceof KeyboardEvent) {
          if (event.key !== 'Escape') continue;
          if (menu.contains(document.activeElement)) menu.querySelector('summary')?.focus();
        }
        if (!menu.contains(event.target as Node) || (event instanceof KeyboardEvent && event.key === 'Escape')) {
          menu.removeAttribute('open');
          // Escape dismisses a menu; it must not also interrupt a Codex run.
          if (event instanceof KeyboardEvent && event.key === 'Escape') event.preventDefault();
        }
      }
    };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, []);
  function closeMenus() { for (const menu of sidebar.current?.querySelectorAll('details[open]') ?? []) menu.removeAttribute('open'); }
  function endDrag() { setDragged(undefined); setDraggedFolder(undefined); setDropTarget(undefined); setFolderTarget(undefined); setRootTarget(false); }
  function topFolder(id: string) {
    const first = folderChildren(metadata.groups)[0];
    if (pending || first?.id === id) return;
    const groups = relocateFolder(metadata.groups, id, undefined, first?.id);
    if (groups !== metadata.groups) onSave({ ...metadata, groups });
  }
  function startDrag(event: DragEvent<HTMLElement>, kind: 'session' | 'folder', id: string) {
    if (pending) { event.preventDefault(); return; }
    event.stopPropagation(); closeMenus();
    event.dataTransfer.setData(kind === 'session' ? sessionDragType : folderDragType, id);
    event.dataTransfer.effectAllowed = 'move';
    if (kind === 'session') setDragged(id); else setDraggedFolder(id);
  }
  function folderDropPosition(event: DragEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientY - rect.top) / rect.height;
    return fraction < .25 ? 'before' : fraction > .75 ? 'after' : 'inside';
  }
  function move(path: string, folder: string) {
    if (pending || (metadata.sessionGroups[path] ?? UNSORTED) === folder) return;
    const ancestors = new Set([folder, ...folderAncestors(metadata.groups, folder)]);
    onSave({ ...metadata, sessionGroups: { ...metadata.sessionGroups, [path]: folder }, groups: metadata.groups.map(f => ancestors.has(f.id) ? { ...f, collapsed: false } : f) });
  }
  function sessionDrop(folder: string) {
    return {
      onDragOver(event: DragEvent<HTMLElement>) {
        if (pending || !event.dataTransfer.types.includes(sessionDragType)) return;
        event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDropTarget(folder);
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(undefined);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        if (pending || !event.dataTransfer.types.includes(sessionDragType)) return;
        const path = event.dataTransfer.getData(sessionDragType);
        event.preventDefault(); event.stopPropagation(); endDrag();
        if (sessions.some(s => s.path === path)) move(path, folder);
      },
    };
  }
  function row(session: SessionItem) {
    const title = sessionTitle(session);
    const receipt = metadata.sessionActivity?.[session.path];
    const status = working.has(session.path) ? 'working' : receipt && receipt.completed > receipt.read ? 'unread' : 'read';
    const statusLabel = status === 'working' ? 'Working' : status === 'unread' ? 'Finished · unread' : 'Finished · read';
    return <div className={`session-item ${session.path === active ? 'active' : ''} ${dragged === session.path ? 'dragging' : ''}`} key={session.path}>
      <button className="session-row" data-session-path={session.path} aria-current={session.path === active ? 'page' : undefined} title={`${title}\n${session.cwd}`} onClick={() => onResume(session.path)} disabled={pending} draggable={false}>
        <span className="session-title">{title}</span>
        <span className={`session-indicator indicator-${status}`} role="img" aria-label={statusLabel} title={status === 'read' ? 'Caught up' : statusLabel}><Icon name={status === 'read' ? 'check' : status === 'unread' ? 'dot' : 'spinner'} size={16} /></span>
      </button>
      <span className="drag-handle session-grip" title={`Drag ${title}`} aria-hidden="true" draggable={!pending} onDragStart={event => startDrag(event, 'session', session.path)} onDragEnd={endDrag}><Icon name="grip" size={16} /></span>
      <details className="row-menu" onToggle={event => positionMenu(event.currentTarget)}>
        <summary aria-label={`Options for ${title}`} title="Session options"><Icon name="more" size={16} /></summary>
        <div className="menu-panel">
          <button onClick={event => { closeMenu(event.currentTarget); onRename(session); }}><Icon name="edit" size={16} />Rename</button>
          <button disabled={pending || working.has(session.path)} title="Hide this chat in Canvas without deleting it" onClick={event => { closeMenu(event.currentTarget); onArchiveChat(session); }}><Icon name="archive" size={16} />Archive chat</button>
          <button className="danger" disabled={pending || working.has(session.path)} title="This may also delete spawned subagent chats" onClick={event => { closeMenu(event.currentTarget); onDeleteChat(session); }}><Icon name="trash" size={16} />Delete chat</button>
        </div>
      </details>
    </div>;
  }
  function folderView(folder: Folder, depth = 0) {
    const siblings = folderChildren(metadata.groups, folder.parentId);
    const index = siblings.findIndex(f => f.id === folder.id);
    const position = folderTarget?.id === folder.id ? folderTarget.position : undefined;
    return <section className={`session-folder ${dropTarget === folder.id ? 'drop-target' : ''} ${position ? `folder-drop-${position}` : ''} ${draggedFolder === folder.id ? 'dragging-folder' : ''}`} aria-label={`Folder ${folder.name}`} data-folder-id={folder.id} key={folder.id} style={{ '--folder-depth': depth } as CSSProperties} {...sessionDrop(folder.id)}>
      <div className="folder-header" onDragOver={event => {
        if (pending || !event.dataTransfer.types.includes(folderDragType)) return;
        event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move';
        setFolderTarget({ id: folder.id, position: folderDropPosition(event) });
      }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFolderTarget(undefined); }} onDrop={event => {
        if (pending || !event.dataTransfer.types.includes(folderDragType)) return;
        event.preventDefault(); event.stopPropagation();
        const id = event.dataTransfer.getData(folderDragType), destination = folderDropPosition(event);
        const groups = dropFolder(metadata.groups, id, folder.id, destination);
        endDrag();
        if (groups !== metadata.groups) onSave({ ...metadata, groups: destination === 'inside' ? groups.map(f => f.id === folder.id ? { ...f, collapsed: false } : f) : groups });
      }}>
        <button className="folder-toggle" aria-expanded={!folder.collapsed} draggable={false} disabled={pending} onKeyDown={event => {
          if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault(); const target = siblings[index + (event.key === 'ArrowUp' ? -1 : 1)];
          if (target) onSave({ ...metadata, groups: dropFolder(metadata.groups, folder.id, target.id, event.key === 'ArrowUp' ? 'before' : 'after') });
        }} onClick={() => onSave({ ...metadata, groups: metadata.groups.map(f => f.id === folder.id ? { ...f, collapsed: !f.collapsed } : f) })}>
          <span className="folder-state" data-folder-state={folder.collapsed ? 'closed' : 'open'}><Icon name="chevron" size={12} /><Icon name={folder.collapsed ? 'folderClosed' : 'folder'} size={19} /></span><span>{folder.name}</span>
        </button>
        <span className="drag-handle folder-grip" title={`Drag folder ${folder.name}`} aria-hidden="true" draggable={!pending} onDragStart={event => startDrag(event, 'folder', folder.id)} onDragEnd={endDrag}><Icon name="grip" size={16} /></span>
        <details className="row-menu folder-menu" onToggle={event => positionMenu(event.currentTarget)}><summary aria-label={`Options for folder ${folder.name}`}><Icon name="more" size={16} /></summary><div className="menu-panel">
          <button onClick={event => { closeMenu(event.currentTarget); onRenameFolder(folder); }}><Icon name="edit" size={16} />Rename</button>
          {folder.id !== UNSORTED && <button disabled={pending} onClick={event => { closeMenu(event.currentTarget); onDeleteFolder(folder); }}><Icon name="trash" size={16} />Delete folder</button>}
        </div></details>
      </div>
      {!folder.collapsed && <div className="folder-sessions">{sessions.filter(s => (metadata.sessionGroups[s.path] ?? UNSORTED) === folder.id).map(row)}{folderChildren(metadata.groups, folder.id).map(child => folderView(child, depth + 1))}</div>}
    </section>;
  }
  return <>
    <button className="sidebar-backdrop" aria-label="Close sidebar" tabIndex={-1} onClick={onClose} />
    <aside className="sidebar" ref={sidebar}>
      <div className="sidebar-header"><strong>Canvas</strong><button className="icon-button" aria-label="Collapse sidebar" title={`Toggle sidebar · ${shortcuts.sidebar.label}`} onClick={onClose}><Icon name="panel" /></button></div>
      <div className="sidebar-actions">
        <button className="new-session" onClick={onNew} disabled={pending}><Icon name="edit" />New chat</button>
        <button className="new-session new-folder" onClick={onNewFolder} disabled={pending}><Icon name="folder" />New folder</button>
        {draggedFolder && <div className="folder-root-drop" data-drop-active={rootTarget || undefined} onDragOver={event => {
          if (pending || !event.dataTransfer.types.includes(folderDragType)) return;
          event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setRootTarget(true); setFolderTarget(undefined);
        }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setRootTarget(false); }} onDrop={event => {
          if (pending || !event.dataTransfer.types.includes(folderDragType)) return;
          event.preventDefault(); topFolder(event.dataTransfer.getData(folderDragType)); endDrag();
        }}><Icon name="arrow" size={18} />Move to top level</div>}
      </div>
      <nav aria-label="Sessions">
        {folderChildren(metadata.groups).map(folder => folderView(folder))}
        {!sessions.length && <p className="sidebar-empty">Your conversations will appear here.</p>}
      </nav>
      <div className="sidebar-footer">
        {usage && <div className="usage-panel" role="status" aria-label="Usage"><strong>Usage</strong>{usage.map((line, index) => {
          const [quota, reset] = line.split(' · Reset ');
          if (line.startsWith('Reset ')) return <div className="usage-row usage-manual-reset" key={index} title="Manual usage reset availability and expiry"><span>Reset </span><span className="usage-reset">{line.slice(6)}</span></div>;
          return reset === undefined ? <div key={index}>{line}</div> : <div className="usage-row" key={index}><span>{quota} </span><span className="usage-reset">Reset {reset}</span></div>;
        })}</div>}
        <details className="sidebar-settings">
          <summary className="icon-button" role="button" aria-label="Settings" title="Settings"><Icon name="settings" size={17} /></summary>
          <div className="sidebar-settings-panel" aria-label="Canvas settings">
            <button type="button" className="context-switch" role="switch" aria-checked={contextEnabled} aria-describedby="context-setting-description"
              onClick={() => onSave({ ...metadata, contextEnabled: !contextEnabled })}>
              <span>Context</span><span className="context-switch-track" aria-hidden="true" />
            </button>
            <p id="context-setting-description">Carry explicit assumptions and agent permission limits across turns.</p>
            <button type="button" className="context-switch" role="switch" aria-checked={notePolishEnabled} aria-describedby="note-polish-setting-description"
              onClick={() => onSave({ ...metadata, notePolishEnabled: !notePolishEnabled })}>
              <span>Auto-polish notes</span><span className="context-switch-track" aria-hidden="true" />
            </button>
            <p id="note-polish-setting-description">Send only submitted notes to a separate model for grammar and formatting, never to your chat.</p>
            {autoUpdateAvailable && <>
              <button type="button" className="context-switch" role="switch" aria-checked={autoUpdateEnabled} aria-describedby="auto-update-setting-description"
                onClick={() => onSave({ ...metadata, autoUpdateEnabled: !autoUpdateEnabled })}>
                <span>Auto-update</span><span className="context-switch-track" aria-hidden="true" />
              </button>
              <p id="auto-update-setting-description">Install updates from origin/main when Canvas is idle.</p>
            </>}
          </div>
        </details>
      </div>
    </aside>
  </>;
}
