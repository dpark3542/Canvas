import { useEffect, useRef, useState, type DragEvent } from 'react';
import type { Folder, Metadata, Preferences, SessionItem } from '../shared.ts';
import { Icon } from './Icon.tsx';
import { shortcuts } from './shortcuts.ts';

const sessionDragType = 'application/x-pi-canvas-session';
export function sessionTitle(session: Pick<SessionItem, 'name' | 'firstMessage'>) {
  return session.name || session.firstMessage.split('\n').find(line => line.trim())?.slice(0, 100) || 'New chat';
}
function age(date: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 60000));
  return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}
function closeMenu(target: HTMLElement) { target.closest('details')?.removeAttribute('open'); }
function positionMenu(menu: HTMLDetailsElement) {
  if (!menu.open) return;
  const summary = menu.querySelector('summary')!.getBoundingClientRect();
  const panel = menu.querySelector<HTMLElement>('.menu-panel')!;
  panel.style.left = `${Math.max(8, Math.min(summary.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(summary.bottom + 4, window.innerHeight - panel.offsetHeight - 8))}px`;
}

export function Sidebar({ metadata, sessions, active, pending, usage, onNew, onResume, onRename, onFolder, onSave, onRefresh }: {
  metadata: Metadata; sessions: SessionItem[]; active?: string; pending: boolean; usage?: string[];
  onNew: () => void; onResume: (path: string) => void; onRename: (session: SessionItem) => void;
  onFolder: (folder?: Folder) => void; onSave: (value: Preferences) => void; onRefresh: () => void;
}) {
  const sidebar = useRef<HTMLElement>(null);
  const [dragged, setDragged] = useState<string>();
  const [dropTarget, setDropTarget] = useState<string>();
  useEffect(() => {
    const close = (event: Event) => {
      for (const menu of sidebar.current?.querySelectorAll('details[open]') ?? []) {
        if (!menu.contains(event.target as Node) || (event instanceof KeyboardEvent && event.key === 'Escape')) menu.removeAttribute('open');
      }
    };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, []);
  function move(path: string, folder: string, expand = false) {
    const sessionGroups = { ...metadata.sessionGroups };
    if (folder) sessionGroups[path] = folder;
    else delete sessionGroups[path];
    onSave({ ...metadata, sessionGroups, groups: expand ? metadata.groups.map(f => f.id === folder ? { ...f, collapsed: false } : f) : metadata.groups });
  }
  function dropHandlers(folder: string) {
    return {
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!event.dataTransfer.types.includes(sessionDragType)) return;
        event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(folder);
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(undefined);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        const path = event.dataTransfer.getData(sessionDragType);
        setDropTarget(undefined); setDragged(undefined);
        if (!sessions.some(s => s.path === path)) return;
        event.preventDefault(); event.stopPropagation();
        move(path, folder, true);
      },
    };
  }
  function row(session: SessionItem) {
    const title = sessionTitle(session);
    return <div className={`session-item ${session.path === active ? 'active' : ''} ${dragged === session.path ? 'dragging' : ''}`} key={session.path}>
      <button className="session-row" data-session-path={session.path} aria-current={session.path === active ? 'page' : undefined} title={`${title}\n${session.cwd}\nDrag into a folder`} onClick={() => onResume(session.path)} disabled={pending} draggable={!pending}
        onDragStart={event => {
          event.dataTransfer.setData(sessionDragType, session.path); event.dataTransfer.effectAllowed = 'move'; setDragged(session.path);
          for (const menu of sidebar.current?.querySelectorAll('details[open]') ?? []) menu.removeAttribute('open');
        }} onDragEnd={() => { setDragged(undefined); setDropTarget(undefined); }}>
        <span className="session-title">{title}</span><span className="session-age">{age(session.modified)}</span>
      </button>
      <details className="row-menu" onToggle={event => positionMenu(event.currentTarget)}>
        <summary aria-label={`Options for ${title}`} title="Session options"><Icon name="more" size={16} /></summary>
        <div className="menu-panel">
          <button onClick={event => { closeMenu(event.currentTarget); onRename(session); }}>Rename</button>
          <label>Move to folder<select aria-label={`Folder for ${title}`} value={metadata.sessionGroups[session.path] ?? ''} onChange={event => { move(session.path, event.target.value); closeMenu(event.currentTarget); }}>
            <option value="">Unfiled</option>{metadata.groups.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </select></label>
          <p title={session.cwd}>{session.cwd}</p>
        </div>
      </details>
    </div>;
  }
  const unfiled = sessions.filter(s => !metadata.sessionGroups[s.path]);
  return <>
    <button className="sidebar-backdrop" aria-label="Close sidebar" onClick={() => onSave({ ...metadata, sidebarCollapsed: true })} />
    <aside className="sidebar" ref={sidebar}>
      <div className="sidebar-header"><strong>Canvas</strong><button className="icon-button" aria-label="Collapse sidebar" title={`Toggle sidebar · ${shortcuts.sidebar.label}`} onClick={() => onSave({ ...metadata, sidebarCollapsed: true })}><Icon name="panel" /></button></div>
      <button className="new-session" onClick={onNew} disabled={pending}><Icon name="edit" />New chat</button>
      <div className="section-label"><span>Folders</span><button className="icon-button" aria-label="New folder" title="New folder" onClick={() => onFolder()}><Icon name="plus" size={16} /></button><button className="icon-button" aria-label="Refresh sessions" title="Refresh sessions" onClick={onRefresh}><Icon name="refresh" size={14} /></button></div>
      <nav aria-label="Sessions">
        {metadata.groups.map(folder => <section className={`session-folder ${dropTarget === folder.id ? 'drop-target' : ''}`} aria-label={`Folder ${folder.name}`} key={folder.id} {...dropHandlers(folder.id)}>
          <div className="folder-header">
            <button className="folder-toggle" aria-expanded={!folder.collapsed} onClick={() => onSave({ ...metadata, groups: metadata.groups.map(f => f.id === folder.id ? { ...f, collapsed: !f.collapsed } : f) })}>
              <Icon name="chevron" size={12} style={{ transform: folder.collapsed ? undefined : 'rotate(90deg)' }} /><Icon name="folder" size={17} /><span>{folder.name}</span>
            </button>
            <details className="row-menu folder-menu" onToggle={event => positionMenu(event.currentTarget)}><summary aria-label={`Options for folder ${folder.name}`}><Icon name="more" size={16} /></summary><div className="menu-panel">
              <button onClick={event => { closeMenu(event.currentTarget); onFolder(folder); }}>Rename folder</button>
              <button onClick={() => onSave({ ...metadata, groups: metadata.groups.filter(f => f.id !== folder.id), sessionGroups: Object.fromEntries(Object.entries(metadata.sessionGroups).filter(([, id]) => id !== folder.id)) })}>Remove folder</button>
              <p>Removing a folder keeps its sessions.</p>
            </div></details>
          </div>
          {!folder.collapsed && <div className="folder-sessions">{sessions.filter(s => metadata.sessionGroups[s.path] === folder.id).map(row)}</div>}
        </section>)}
        <section className={`session-folder ${dropTarget === '' ? 'drop-target' : ''}`} aria-label="Unfiled sessions" {...dropHandlers('')}>
          <button className="folder-toggle unfiled-toggle" aria-expanded={!metadata.ungroupedCollapsed} onClick={() => onSave({ ...metadata, ungroupedCollapsed: !metadata.ungroupedCollapsed })}>
            <Icon name="chevron" size={12} style={{ transform: metadata.ungroupedCollapsed ? undefined : 'rotate(90deg)' }} /><span>Unfiled</span>
          </button>
          {!metadata.ungroupedCollapsed && unfiled.map(row)}
        </section>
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
