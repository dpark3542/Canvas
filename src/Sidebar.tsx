import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import type { Folder, Metadata, Preferences, SessionItem } from '../shared.ts';
import { UNSORTED, dropFolder, folderAncestors, folderChildren, folderLabel, orderedFolders, relocateFolder, removeFolder } from '../folders.ts';
import { Icon } from './Icon.tsx';
import { shortcuts } from './shortcuts.ts';

const sessionDragType = 'application/x-pi-canvas-session';
const folderDragType = 'application/x-pi-canvas-folder';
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

export function Sidebar({ metadata, sessions, active, working, pending, usage, onNew, onResume, onRename, onFolder, onSave, onRefresh }: {
  metadata: Metadata; sessions: SessionItem[]; active?: string; working?: string; pending: boolean; usage?: string[];
  onNew: () => void; onResume: (path: string) => void; onRename: (session: SessionItem) => void;
  onFolder: (folder?: Folder, parentId?: string) => void; onSave: (value: Preferences) => void; onRefresh: () => void;
}) {
  const sidebar = useRef<HTMLElement>(null);
  const [dragged, setDragged] = useState<string>();
  const [draggedFolder, setDraggedFolder] = useState<string>();
  const [dropTarget, setDropTarget] = useState<string>();
  const [folderTarget, setFolderTarget] = useState<{ id: string; position: 'before' | 'inside' | 'after' }>();
  useEffect(() => {
    const close = (event: Event) => {
      for (const menu of sidebar.current?.querySelectorAll('details[open]') ?? []) {
        if (!menu.contains(event.target as Node) || (event instanceof KeyboardEvent && event.key === 'Escape')) menu.removeAttribute('open');
      }
    };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, []);
  function closeMenus() { for (const menu of sidebar.current?.querySelectorAll('details[open]') ?? []) menu.removeAttribute('open'); }
  function endDrag() { setDragged(undefined); setDraggedFolder(undefined); setDropTarget(undefined); setFolderTarget(undefined); }
  function move(path: string, folder: string, expand = false) {
    const ancestors = new Set([folder, ...folderAncestors(metadata.groups, folder)]);
    onSave({ ...metadata, sessionGroups: { ...metadata.sessionGroups, [path]: folder }, groups: expand ? metadata.groups.map(f => ancestors.has(f.id) ? { ...f, collapsed: false } : f) : metadata.groups });
  }
  function sessionDrop(folder: string) {
    return {
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!event.dataTransfer.types.includes(sessionDragType)) return;
        event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDropTarget(folder);
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(undefined);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        if (!event.dataTransfer.types.includes(sessionDragType)) return;
        const path = event.dataTransfer.getData(sessionDragType);
        event.preventDefault(); event.stopPropagation(); endDrag();
        if (sessions.some(s => s.path === path)) move(path, folder, true);
      },
    };
  }
  function row(session: SessionItem) {
    const title = sessionTitle(session);
    const receipt = metadata.sessionActivity?.[session.path];
    const status = working === session.path ? 'working' : receipt && receipt.completed > receipt.read ? 'unread' : 'read';
    const statusLabel = status === 'working' ? 'Working' : status === 'unread' ? 'Finished · unread' : 'Finished · read';
    return <div className={`session-item ${session.path === active ? 'active' : ''} ${dragged === session.path ? 'dragging' : ''}`} key={session.path}>
      <button className="session-row" data-session-path={session.path} aria-current={session.path === active ? 'page' : undefined} title={`${title}\n${session.cwd}\nDrag into a folder`} onClick={() => onResume(session.path)} disabled={pending} draggable={!pending}
        onDragStart={event => { event.stopPropagation(); event.dataTransfer.setData(sessionDragType, session.path); event.dataTransfer.effectAllowed = 'move'; setDragged(session.path); closeMenus(); }} onDragEnd={endDrag}>
        <span className="session-title">{title}</span>
        <span className={`session-indicator indicator-${status}`} role="img" aria-label={statusLabel} title={statusLabel}>{status === 'read' ? <Icon name="check" size={14} /> : status === 'unread' ? <Icon name="dot" size={14} /> : <Icon name="spinner" size={14} />}</span>
      </button>
      <details className="row-menu" onToggle={event => positionMenu(event.currentTarget)}>
        <summary aria-label={`Options for ${title}`} title="Session options"><Icon name="more" size={16} /></summary>
        <div className="menu-panel">
          <button onClick={event => { closeMenu(event.currentTarget); onRename(session); }}>Rename</button>
          <label>Move to folder<select aria-label={`Folder for ${title}`} value={metadata.sessionGroups[session.path] ?? UNSORTED} onChange={event => { move(session.path, event.target.value, true); closeMenu(event.currentTarget); }}>
            {orderedFolders(metadata.groups).map(folder => <option key={folder.id} value={folder.id}>{folderLabel(metadata.groups, folder.id)}</option>)}
          </select></label>
          <p title={session.cwd}>{session.cwd}</p>
        </div>
      </details>
    </div>;
  }
  function folderView(folder: Folder, depth = 0) {
    const siblings = folderChildren(metadata.groups, folder.parentId);
    const index = siblings.findIndex(f => f.id === folder.id);
    const position = folderTarget?.id === folder.id ? folderTarget.position : undefined;
    const parents = orderedFolders(metadata.groups).filter(f => f.id !== folder.id && !folderAncestors(metadata.groups, f.id).includes(folder.id));
    return <section className={`session-folder ${dropTarget === folder.id ? 'drop-target' : ''} ${position ? `folder-drop-${position}` : ''} ${draggedFolder === folder.id ? 'dragging-folder' : ''}`} aria-label={`Folder ${folder.name}`} data-folder-id={folder.id} key={folder.id} style={{ '--folder-depth': depth } as CSSProperties} {...sessionDrop(folder.id)}>
      <div className="folder-header" onDragOver={event => {
        if (!event.dataTransfer.types.includes(folderDragType)) return;
        event.preventDefault(); event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        const fraction = (event.clientY - rect.top) / rect.height;
        setFolderTarget({ id: folder.id, position: fraction < .25 ? 'before' : fraction > .75 ? 'after' : 'inside' });
      }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFolderTarget(undefined); }} onDrop={event => {
        if (!event.dataTransfer.types.includes(folderDragType)) return;
        event.preventDefault(); event.stopPropagation();
        const id = event.dataTransfer.getData(folderDragType);
        const groups = dropFolder(metadata.groups, id, folder.id, folderTarget?.id === folder.id ? folderTarget.position : 'inside');
        endDrag();
        if (groups !== metadata.groups) onSave({ ...metadata, groups: groups.map(f => f.id === folder.id ? { ...f, collapsed: false } : f) });
      }}>
        <button className="folder-toggle" aria-expanded={!folder.collapsed} draggable={!pending} title="Drag to reorder; drop in the middle to nest" onDragStart={event => { event.stopPropagation(); event.dataTransfer.setData(folderDragType, folder.id); event.dataTransfer.effectAllowed = 'move'; setDraggedFolder(folder.id); closeMenus(); }} onDragEnd={endDrag} onClick={() => onSave({ ...metadata, groups: metadata.groups.map(f => f.id === folder.id ? { ...f, collapsed: !f.collapsed } : f) })}>
          <Icon name="chevron" size={12} style={{ transform: folder.collapsed ? undefined : 'rotate(90deg)' }} /><Icon name="folder" size={18} /><span>{folder.name}</span>
        </button>
        <details className="row-menu folder-menu" onToggle={event => positionMenu(event.currentTarget)}><summary aria-label={`Options for folder ${folder.name}`}><Icon name="more" size={16} /></summary><div className="menu-panel">
          <button onClick={event => { closeMenu(event.currentTarget); onFolder(undefined, folder.id); }}>New subfolder</button>
          <button onClick={event => { closeMenu(event.currentTarget); onFolder(folder); }}>Rename folder</button>
          <button disabled={index === 0} onClick={event => { closeMenu(event.currentTarget); onSave({ ...metadata, groups: dropFolder(metadata.groups, folder.id, siblings[index - 1].id, 'before') }); }}>Move folder up</button>
          <button disabled={index === siblings.length - 1} onClick={event => { closeMenu(event.currentTarget); onSave({ ...metadata, groups: dropFolder(metadata.groups, folder.id, siblings[index + 1].id, 'after') }); }}>Move folder down</button>
          <label>Parent folder<select aria-label={`Parent folder for ${folder.name}`} value={folder.parentId ?? ''} onChange={event => { onSave({ ...metadata, groups: relocateFolder(metadata.groups, folder.id, event.target.value || undefined) }); closeMenu(event.currentTarget); }}><option value="">Top level</option>{parents.map(f => <option key={f.id} value={f.id}>{folderLabel(metadata.groups, f.id)}</option>)}</select></label>
          {folder.id !== UNSORTED && <button onClick={event => { closeMenu(event.currentTarget); onSave({ ...metadata, groups: removeFolder(metadata.groups, folder.id), sessionGroups: Object.fromEntries(Object.entries(metadata.sessionGroups).map(([path, id]) => [path, id === folder.id ? UNSORTED : id])) }); }}>Remove folder</button>}
          <p>{folder.id === UNSORTED ? 'New and unassigned chats go here.' : 'Removing a folder keeps its sessions and promotes its subfolders.'}</p>
        </div></details>
      </div>
      {!folder.collapsed && <div className="folder-sessions">{sessions.filter(s => (metadata.sessionGroups[s.path] ?? UNSORTED) === folder.id).map(row)}{folderChildren(metadata.groups, folder.id).map(child => folderView(child, depth + 1))}</div>}
    </section>;
  }
  return <>
    <button className="sidebar-backdrop" aria-label="Close sidebar" onClick={() => onSave({ ...metadata, sidebarCollapsed: true })} />
    <aside className="sidebar" ref={sidebar}>
      <div className="sidebar-header"><strong>Canvas</strong><button className="icon-button" aria-label="Collapse sidebar" title={`Toggle sidebar · ${shortcuts.sidebar.label}`} onClick={() => onSave({ ...metadata, sidebarCollapsed: true })}><Icon name="panel" /></button></div>
      <button className="new-session" onClick={onNew} disabled={pending}><Icon name="edit" />New chat</button>
      <div className="section-label"><span>Folders</span><button className="icon-button" aria-label="New folder" title="New folder" onClick={() => onFolder()}><Icon name="plus" size={17} /></button><button className="icon-button" aria-label="Refresh sessions" title="Refresh sessions" onClick={onRefresh}><Icon name="refresh" size={15} /></button></div>
      <nav aria-label="Sessions">
        {folderChildren(metadata.groups).map(folder => folderView(folder))}
        {draggedFolder && <div className="folder-root-drop" onDragOver={event => { if (event.dataTransfer.types.includes(folderDragType)) event.preventDefault(); }} onDrop={event => { event.preventDefault(); const id = event.dataTransfer.getData(folderDragType); onSave({ ...metadata, groups: relocateFolder(metadata.groups, id) }); endDrag(); }}>Move to top level</div>}
        {!sessions.length && <p className="sidebar-empty">Your Pi sessions will appear here.</p>}
      </nav>
      <div className="sidebar-footer">
        <div className="usage-panel" role="status" aria-label="Usage"><strong>Usage</strong>{(usage ?? ['Open a session to load usage.']).map((line, index) => {
          const [quota, reset] = line.split(' · Reset ');
          if (line.startsWith('Reset ')) return <div className="usage-row usage-manual-reset" key={index} title="Manual usage reset availability and expiry"><span>Reset </span><span className="usage-reset">{line.slice(6)}</span></div>;
          return reset === undefined ? <div key={index}>{line}</div> : <div className="usage-row" key={index}><span>{quota} </span><span className="usage-reset">Reset {reset}</span></div>;
        })}</div>
      </div>
    </aside>
  </>;
}
