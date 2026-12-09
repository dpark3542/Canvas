import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import type { Folder, Metadata, Preferences, SessionItem } from '../shared.ts';
import { UNSORTED, dropFolder, folderAncestors, folderChildren, orderedSessions, placeSession, relocateFolder } from '../folders.ts';
import { HooksMenu } from './HooksMenu.tsx';
import type { CanvasHook, HookAction, HooksView } from '../hooks.ts';
import { Icon } from './Icon.tsx';
import { shortcuts } from './shortcuts.ts';

const sessionDragType = 'application/x-canvas-codex-session';
const folderDragType = 'application/x-canvas-codex-folder';
export function sessionTitle(session: Pick<SessionItem, 'name' | 'firstMessage'>) {
  return session.name || session.firstMessage.split('\n').find(line => line.trim())?.slice(0, 100) || 'New chat';
}
function dismissMenu(menu: HTMLDetailsElement) {
  menu.querySelector<HTMLElement>(':scope > .menu-panel')?.hidePopover?.();
  menu.open = false;
}
function closeMenu(target: HTMLElement) {
  const menu = target.closest('details');
  if (menu) dismissMenu(menu);
}
function positionMenu(menu: HTMLDetailsElement) {
  const panel = menu.querySelector<HTMLElement>('.menu-panel')!;
  if (!menu.open) { panel.hidePopover?.(); return; }
  const summary = menu.querySelector('summary')!.getBoundingClientRect();
  const spaceBelow = window.innerHeight - summary.bottom - 12;
  const spaceAbove = summary.top - 12;
  panel.style.maxHeight = '';
  panel.showPopover?.();
  const above = panel.offsetHeight > spaceBelow && spaceAbove > spaceBelow;
  panel.style.maxHeight = `${Math.max(0, above ? spaceAbove : spaceBelow)}px`;
  panel.style.left = `${Math.max(8, Math.min(summary.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 8))}px`;
  panel.style.top = `${above ? summary.top - 4 - panel.offsetHeight : summary.bottom + 4}px`;
}

export function Sidebar({ metadata, autoUpdateAvailable, sessions, active, sessionId, loadHooks, changeHook, working, pending, usage, onNew, onResume, onRename, onArchiveChat, onDeleteChat, onNewFolder, onRenameFolder, onDeleteFolder, onSave, onClose }: {
  sessionId?: string; loadHooks: () => Promise<HooksView>; changeHook: (action: HookAction, hook: CanvasHook, sessionId: string | null) => Promise<HooksView>;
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
  const [sessionTarget, setSessionTarget] = useState<{ path: string; position: 'before' | 'after' }>();
  const [dropTarget, setDropTarget] = useState<string>();
  const [rootTarget, setRootTarget] = useState(false);
  const [folderTarget, setFolderTarget] = useState<{ id: string; position: 'before' | 'inside' | 'after' }>();
  useEffect(() => {
    const close = (event: Event) => {
      for (const menu of sidebar.current?.querySelectorAll<HTMLDetailsElement>('details[open]') ?? []) {
        if (menu.matches('.sidebar-settings, .sidebar-hooks') && event instanceof KeyboardEvent) {
          if (event.key !== 'Escape') continue;
          if (menu.contains(document.activeElement)) menu.querySelector('summary')?.focus();
        }
        if (!menu.contains(event.target as Node) || (event instanceof KeyboardEvent && event.key === 'Escape')) {
          if (event instanceof KeyboardEvent && event.key === 'Escape' && menu.matches('.row-menu') && menu.contains(document.activeElement)) menu.querySelector('summary')?.focus();
          dismissMenu(menu);
          // Escape dismisses a menu; it must not also interrupt a Codex run.
          if (event instanceof KeyboardEvent && event.key === 'Escape') event.preventDefault();
        }
      }
    };
    const closeRowMenus = () => sidebar.current?.querySelectorAll<HTMLDetailsElement>('.row-menu[open]').forEach(dismissMenu);
    const tree = sidebar.current?.querySelector('nav');
    const slot = sidebar.current?.parentElement;
    const visibility = new MutationObserver(() => { if (slot?.inert) closeRowMenus(); });
    if (slot) visibility.observe(slot, { attributes: true, attributeFilter: ['inert'] });
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    tree?.addEventListener('scroll', closeRowMenus);
    window.addEventListener('resize', closeRowMenus);
    return () => {
      document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close);
      tree?.removeEventListener('scroll', closeRowMenus); window.removeEventListener('resize', closeRowMenus); visibility.disconnect();
    };
  }, []);
  function closeMenus() { sidebar.current?.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(dismissMenu); }
  function endDrag() { setDragged(undefined); setDraggedFolder(undefined); setDropTarget(undefined); setSessionTarget(undefined); setFolderTarget(undefined); setRootTarget(false); }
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
  const byFolder = useMemo(() => {
    const grouped = new Map<string, SessionItem[]>();
    for (const session of orderedSessions(sessions, metadata.sessionOrder)) {
      const folder = metadata.sessionGroups[session.path] ?? UNSORTED;
      const rows = grouped.get(folder);
      if (rows) rows.push(session); else grouped.set(folder, [session]);
    }
    return grouped;
  }, [sessions, metadata.sessionGroups, metadata.sessionOrder]);
  const folderSessions = (folder: string) => byFolder.get(folder) ?? [];
  function move(path: string, folder: string, placement?: { path: string; position: 'before' | 'after' }) {
    if (pending || !sessions.some(session => session.path === path)) return;
    const sameFolder = (metadata.sessionGroups[path] ?? UNSORTED) === folder;
    const sessionOrder = placement ? placeSession(metadata.sessionOrder, folderSessions(folder).map(s => s.path), path, placement.path, placement.position)
      : sameFolder ? undefined : metadata.sessionOrder?.filter(entry => entry !== path);
    if (!sessionOrder && (sameFolder || placement)) return;
    const ancestors = new Set([folder, ...folderAncestors(metadata.groups, folder)]);
    onSave({ ...metadata, ...(sessionOrder ? { sessionOrder } : {}), sessionGroups: sameFolder ? metadata.sessionGroups : { ...metadata.sessionGroups, [path]: folder },
      groups: sameFolder ? metadata.groups : metadata.groups.map(f => ancestors.has(f.id) ? { ...f, collapsed: false } : f) });
  }
  function sessionDropPosition(event: DragEvent<HTMLElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2 ? 'before' : 'after';
  }
  function sessionDrop(folder: string) {
    return {
      onDragOver(event: DragEvent<HTMLElement>) {
        if (pending || !event.dataTransfer.types.includes(sessionDragType)) return;
        event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDropTarget(folder); setSessionTarget(undefined);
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
  function row(session: SessionItem, folder: string) {
    const title = sessionTitle(session);
    const receipt = metadata.sessionActivity?.[session.path];
    const status = working.has(session.path) ? 'working' : receipt && receipt.completed > receipt.read ? 'unread' : 'read';
    const statusLabel = status === 'working' ? 'Working' : status === 'unread' ? 'Finished · unread' : 'Finished · read';
    return <div className={`session-item ${session.path === active ? 'active' : ''} ${dragged === session.path ? 'dragging' : ''}`}
      data-session-drop={sessionTarget?.path === session.path ? sessionTarget.position : undefined} key={session.path}
      onDragOver={event => {
        if (pending || !event.dataTransfer.types.includes(sessionDragType)) return;
        event.preventDefault(); event.stopPropagation();
        event.dataTransfer.dropEffect = dragged === session.path ? 'none' : 'move';
        setDropTarget(undefined);
        const position = sessionDropPosition(event);
        setSessionTarget(old => dragged === session.path ? undefined : old?.path === session.path && old.position === position ? old : { path: session.path, position });
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          setSessionTarget(old => old?.path === session.path ? undefined : old);
        }
      }}
      onDrop={event => {
        if (pending || !event.dataTransfer.types.includes(sessionDragType)) return;
        event.preventDefault(); event.stopPropagation();
        const path = event.dataTransfer.getData(sessionDragType), position = sessionDropPosition(event);
        endDrag();
        move(path, folder, { path: session.path, position });
      }}>
      <button className="session-row" data-session-path={session.path} aria-current={session.path === active ? 'page' : undefined} title={`${title}\n${session.cwd}`} onClick={() => onResume(session.path)} disabled={pending} draggable={false}>
        <span className="session-title">{title}</span>
        <span className={`session-indicator indicator-${status}`} role="img" aria-label={statusLabel} title={status === 'read' ? 'Caught up' : statusLabel}><Icon name={status === 'read' ? 'check' : status === 'unread' ? 'dot' : 'spinner'} size={16} /></span>
      </button>
      <span className="drag-handle session-grip" title={`Drag ${title}`} aria-hidden="true" draggable={!pending} onDragStart={event => startDrag(event, 'session', session.path)} onDragEnd={endDrag}><Icon name="grip" size={16} /></span>
      <details className="row-menu" onToggle={event => positionMenu(event.currentTarget)}>
        <summary aria-label={`Options for ${title}`} title="Session options"><Icon name="more" size={16} /></summary>
        <div className="menu-panel" popover="manual">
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
        <details className="row-menu folder-menu" onToggle={event => positionMenu(event.currentTarget)}><summary aria-label={`Options for folder ${folder.name}`}><Icon name="more" size={16} /></summary><div className="menu-panel" popover="manual">
          <button onClick={event => { closeMenu(event.currentTarget); onRenameFolder(folder); }}><Icon name="edit" size={16} />Rename</button>
          {folder.id !== UNSORTED && <button disabled={pending} onClick={event => { closeMenu(event.currentTarget); onDeleteFolder(folder); }}><Icon name="trash" size={16} />Delete folder</button>}
        </div></details>
      </div>
      {!folder.collapsed && <div className="folder-sessions">{folderSessions(folder.id).map(session => row(session, folder.id))}{folderChildren(metadata.groups, folder.id).map(child => folderView(child, depth + 1))}</div>}
    </section>;
  }
  return <>
    <button className="sidebar-backdrop" aria-label="Close sidebar" tabIndex={-1} onClick={onClose} />
    <aside className="sidebar" ref={sidebar}>
      <div className="sidebar-header"><div className="sidebar-brand"><strong>Canvas</strong>{' '}<span className="sidebar-version">{__CANVAS_BUILD_VERSION__ ?? 'version unavailable'}</span></div><button className="icon-button" aria-label="Collapse sidebar" title={`Toggle sidebar · ${shortcuts.sidebar.label}`} onClick={onClose}><Icon name="panel" /></button></div>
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
        <div className="sidebar-footer-controls"><details className="sidebar-settings">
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
        <HooksMenu sessionId={sessionId} loadHooks={loadHooks} changeHook={changeHook} pending={pending} />
        </div>
      </div>
    </aside>
  </>;
}
