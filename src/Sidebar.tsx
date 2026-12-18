import type { UsageReadout } from '../shared.ts';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { Folder, Metadata, Preferences, SessionDiscoveryStatus, SessionItem } from '../shared.ts';
import { UNSORTED, dropFolder, folderAncestors, folderChildren, orderedSessions, placeSession, relocateFolder, unsortedFolder } from '../folders.ts';
import { McpMenu, type McpServerRow } from './McpMenu.tsx';
import { HooksMenu } from './HooksMenu.tsx';
import { UsagePanel } from './UsagePanel.tsx';
import type { CanvasHook, HookAction, HooksView } from '../hooks.ts';
import { Icon } from './Icon.tsx';
import { StatusBadge } from './StatusBadge.tsx';
import { useSidebarMotion } from './sidebar-motion.ts';
import { shortcuts } from './shortcuts.ts';
import { validVSCodeSSHHost } from './workspaceFileLink.ts';

type DirectorySuggestion = { path: string; name: string };
async function loadDirectorySuggestions(query: string, signal: AbortSignal): Promise<DirectorySuggestion[]> {
  const response = await fetch(`/api/directory-suggestions?${new URLSearchParams({ q: query })}`, { signal });
  return response.ok ? (await response.json()).directories : [];
}

const sessionDragType = 'application/x-canvas-codex-session';
const folderDragType = 'application/x-canvas-codex-folder';
export function sessionTitle(session: Pick<SessionItem, 'name' | 'firstMessage'>) {
  return session.name || session.firstMessage.split('\n').find(line => line.trim())?.slice(0, 100) || 'New chat';
}
type MenuTarget = { kind: 'session' | 'folder'; key: string } | { kind: 'tree' };
type RowMenu = { trigger: HTMLElement; x: number; y: number } & MenuTarget;

export function Sidebar({ metadata, homeDirectory, vscodeSSHHost, saveVSCodeSSHHost, autoUpdateAvailable, shutdownHook, shutdownDeadline, saveShutdownHook, sessionDiscovery, sessions, active, sessionId, loadHooks, changeHook, loadMcpServers, saveMcpIcon, working, wakePending, pending, usage, onNew, onResume, onRename, onArchiveChat, onDeleteChat, onNewFolder, onRenameFolder, onChangeFolderDirectory, onEditFolderPrompt, onDeleteFolder, onSave, onClose }: {
  loadMcpServers: (sessionId: string | undefined, signal?: AbortSignal) => Promise<{ servers: McpServerRow[] }>; saveMcpIcon: (server: string, src: string | null) => Promise<void>;
  sessionId?: string; loadHooks: () => Promise<HooksView>; changeHook: (action: HookAction, hook: CanvasHook, sessionId: string | null) => Promise<HooksView>;
  metadata: Metadata; homeDirectory: string; vscodeSSHHost: string; saveVSCodeSSHHost: (alias: string) => void; autoUpdateAvailable?: boolean; shutdownHook?: string; shutdownDeadline?: number; saveShutdownHook?: (path: string) => Promise<void>; sessionDiscovery: SessionDiscoveryStatus; sessions: SessionItem[]; active?: string; working: Set<string>; wakePending: Set<string>; pending: boolean; usage?: UsageReadout;
  onNew: (folderId: string) => void; onResume: (path: string) => void; onRename: (session: SessionItem) => void;
  onArchiveChat: (session: SessionItem) => void;
  onDeleteChat: (session: SessionItem) => void; onDeleteFolder: (folder: Folder) => void;
  onNewFolder: () => void; onRenameFolder: (folder: Folder) => void; onEditFolderPrompt: (folder: Folder) => void; onChangeFolderDirectory: (folder: Folder, cwd: string) => Promise<unknown>; onSave: (value: Preferences) => void; onClose: () => void;
}) {
  const sidebar = useRef<HTMLElement>(null);
  const tree = useRef<HTMLElement>(null);
  const folders = useMemo(() => {
    const unsorted = metadata.groups.find(folder => folder.id === UNSORTED);
    // This built-in bucket is always a root, even with stale saved preferences.
    return unsorted
      ? metadata.groups.map(folder => folder === unsorted ? unsortedFolder(unsorted.collapsed) : folder)
      : [unsortedFolder(metadata.ungroupedCollapsed), ...metadata.groups];
  }, [metadata.groups, metadata.ungroupedCollapsed]);
  useSidebarMotion(tree, [...folders.map(folder => `folder:${folder.id}`), ...sessions.map(session => `chat:${session.path}`)], sessionDiscovery === 'ready');
  const contextEnabled = metadata.contextEnabled === true;
  const notePolishEnabled = metadata.notePolishEnabled === true;
  const autoUpdateEnabled = metadata.autoUpdateEnabled !== false;
  const autoShutdownEnabled = metadata.autoShutdownEnabled === true;
  const [dragged, setDragged] = useState<string>();
  const [draggedFolder, setDraggedFolder] = useState<string>();
  const [sessionTarget, setSessionTarget] = useState<{ path: string; position: 'before' | 'after' }>();
  const [dropTarget, setDropTarget] = useState<string>();
  const [rootTarget, setRootTarget] = useState(false);
  const [folderTarget, setFolderTarget] = useState<{ id: string; position: 'before' | 'inside' | 'after' }>();
  const [rowMenu, setRowMenu] = useState<RowMenu>();
  const rowPanel = useRef<HTMLDivElement>(null);
  const menuSession = rowMenu?.kind === 'session' ? sessions.find(session => session.path === rowMenu.key) : undefined;
  const menuFolder = rowMenu?.kind === 'folder' ? folders.find(folder => folder.id === rowMenu.key) : undefined;
  const menuTree = rowMenu?.kind === 'tree';
  const menuVisible = !!(menuSession || menuFolder || menuTree);
  function closeRowMenu(restoreFocus = false) {
    if (restoreFocus) rowMenu?.trigger.focus({ preventScroll: true });
    setRowMenu(undefined);
  }
  useLayoutEffect(() => {
    const panel = rowPanel.current;
    if (!rowMenu || !menuVisible || !panel) return;
    panel.showPopover?.();
    const margin = 8;
    const position = () => {
      const width = panel.offsetWidth, height = panel.offsetHeight;
      const top = rowMenu.y + height > innerHeight - margin ? rowMenu.y - height : rowMenu.y;
      panel.style.left = `${Math.max(margin, Math.min(rowMenu.x, innerWidth - width - margin))}px`;
      panel.style.top = `${Math.max(margin, Math.min(top, innerHeight - height - margin))}px`;
    };
    position();
    const resize = new ResizeObserver(position);
    resize.observe(panel);
    panel.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    return () => { resize.disconnect(); panel.hidePopover?.(); };
  }, [rowMenu, menuVisible]);
  useEffect(() => {
    const close = (event: Event) => {
      for (const menu of sidebar.current?.querySelectorAll<HTMLDetailsElement>('details[open]') ?? []) {
        const escape = event instanceof window.KeyboardEvent && event.key === 'Escape';
        if (event instanceof window.KeyboardEvent && !escape) continue;
        if (escape || !menu.contains(event.target as Node)) {
          if (escape && menu.contains(document.activeElement)) menu.querySelector('summary')?.focus();
          menu.open = false;
          if (escape) event.preventDefault();
        }
      }
    };
    const closeRow = () => setRowMenu(undefined);
    const closeOutside = (event: PointerEvent) => {
      if (!rowPanel.current?.contains(event.target as Node)) closeRow();
    };
    const tree = sidebar.current?.querySelector('nav');
    const slot = sidebar.current?.parentElement;
    const visibility = new MutationObserver(() => { if (slot?.inert) closeRow(); });
    if (slot) visibility.observe(slot, { attributes: true, attributeFilter: ['inert'] });
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', closeOutside);
    tree?.addEventListener('scroll', closeRow);
    window.addEventListener('resize', closeRow);
    return () => {
      document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', closeOutside);
      tree?.removeEventListener('scroll', closeRow); window.removeEventListener('resize', closeRow); visibility.disconnect();
    };
  }, []);
  function closeMenus() {
    closeRowMenu();
    sidebar.current?.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(menu => { menu.open = false; });
  }
  function openRowMenu(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, target: MenuTarget) {
    if (pending) return;
    const trigger = target.kind === 'tree' || event.currentTarget instanceof HTMLButtonElement ? event.currentTarget :
      event.currentTarget.querySelector<HTMLButtonElement>('button');
    if (!trigger) return;
    event.preventDefault(); event.stopPropagation();
    const anchor = trigger.getBoundingClientRect();
    const pointer = 'clientX' in event && (event.clientX !== 0 || event.clientY !== 0);
    closeMenus();
    setRowMenu({ ...target, trigger, x: pointer ? event.clientX : anchor.left + 8, y: pointer ? event.clientY : target.kind === 'tree' ? anchor.top + 8 : anchor.bottom });
  }
  function isMenuKey(event: KeyboardEvent<HTMLElement>) {
    return event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
  }
  function endDrag() { setDragged(undefined); setDraggedFolder(undefined); setDropTarget(undefined); setSessionTarget(undefined); setFolderTarget(undefined); setRootTarget(false); }
  function topFolder(id: string) {
    const first = folderChildren(folders)[0];
    if (pending || first?.id === id) return;
    const groups = relocateFolder(folders, id, undefined, first?.id);
    if (groups !== folders) onSave({ ...metadata, groups });
  }
  function startDrag(event: DragEvent<HTMLElement>, kind: 'session' | 'folder', id: string) {
    if (pending) { event.preventDefault(); return; }
    event.stopPropagation(); closeMenus();
    event.dataTransfer.setData(kind === 'session' ? sessionDragType : folderDragType, id);
    event.dataTransfer.effectAllowed = 'move';
    if (kind === 'session') setDragged(id); else setDraggedFolder(id);
  }
  function folderDropAt(event: DragEvent<HTMLElement>, source?: string) {
    if (!source) return;
    const y = event.clientY;
    const headers = event.currentTarget.querySelectorAll<HTMLElement>('.folder-header');
    let previous: { id: string; bottom: number } | undefined;
    for (const header of headers) {
      const id = header.parentElement?.dataset.folderId;
      if (!id) continue;
      const { top, bottom, height } = header.getBoundingClientRect();
      if (y < top) {
        // Include the gap between rows; choose whichever edge is nearer.
        if (previous && y - previous.bottom < top - y) return { id: previous.id, position: 'after' } as const;
        return { id, position: 'before' } as const;
      }
      if (y <= bottom) {
        const fraction = (y - top) / height;
        const position = source === UNSORTED ? (fraction < .5 ? 'before' : 'after')
          : fraction < 1 / 3 ? 'before' : fraction > 2 / 3 ? 'after' : 'inside';
        return { id, position } as const;
      }
      previous = { id, bottom };
    }
    if (previous) return { id: previous.id, position: 'after' } as const;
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
    const ancestors = new Set([folder, ...folderAncestors(folders, folder)]);
    onSave({ ...metadata, ...(sessionOrder ? { sessionOrder } : {}), sessionGroups: sameFolder ? metadata.sessionGroups : { ...metadata.sessionGroups, [path]: folder },
      groups: sameFolder ? folders : folders.map(f => ancestors.has(f.id) ? { ...f, collapsed: false } : f) });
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
    const wake = wakePending.has(session.path);
    const status = working.has(session.path) ? 'working' : receipt && receipt.completed > receipt.read ? 'unread' : 'read';
    const statusLabel = status === 'working' ? 'Working' : status === 'unread' ? 'Finished · unread' : 'Finished · read';
    return <div className={`session-item ${session.path === active ? 'active' : ''} ${dragged === session.path ? 'dragging' : ''}`}
      data-sidebar-motion-row={`chat:${session.path}`} data-session-drop={sessionTarget?.path === session.path ? sessionTarget.position : undefined} key={session.path}
      onContextMenu={event => openRowMenu(event, { kind: 'session', key: session.path })}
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
      <button className="session-row" data-session-path={session.path} aria-current={session.path === active ? 'page' : undefined} title={`${title}\n${session.cwd}`} onClick={() => onResume(session.path)} onKeyDown={event => { if (isMenuKey(event)) openRowMenu(event, { kind: 'session', key: session.path }); }} disabled={pending} draggable={!pending} onDragStart={event => startDrag(event, 'session', session.path)} onDragEnd={endDrag}>
        <span className="session-title">{title}</span>
        {wake && <StatusBadge state="wake" label="Background wake-up pending" title="Background" />}
        {(!wake || status !== 'read') && <StatusBadge state={status} label={statusLabel} title={status === 'read' ? 'Caught up' : statusLabel} />}
      </button>
    </div>;
  }
  function folderView(folder: Folder, depth = 0) {
    const siblings = folderChildren(folders, folder.parentId);
    const index = siblings.findIndex(f => f.id === folder.id);
    const position = folderTarget?.id === folder.id ? folderTarget.position : undefined;
    return <section className={`session-folder ${dropTarget === folder.id ? 'drop-target' : ''} ${position ? `folder-drop-${position}` : ''} ${draggedFolder === folder.id ? 'dragging-folder' : ''}`} aria-label={`Folder ${folder.name}`} data-folder-id={folder.id} key={folder.id} style={{ '--folder-depth': depth } as CSSProperties} {...sessionDrop(folder.id)}>
      <div className="folder-header" data-sidebar-motion-row={`folder:${folder.id}`} onContextMenu={event => openRowMenu(event, { kind: 'folder', key: folder.id })}>
        <button className="folder-toggle" aria-expanded={!folder.collapsed} draggable={!pending} onDragStart={event => startDrag(event, 'folder', folder.id)} onDragEnd={endDrag} disabled={pending} onKeyDown={event => {
          if (isMenuKey(event)) { openRowMenu(event, { kind: 'folder', key: folder.id }); return; }
          if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault(); const target = siblings[index + (event.key === 'ArrowUp' ? -1 : 1)];
          if (target) onSave({ ...metadata, groups: dropFolder(folders, folder.id, target.id, event.key === 'ArrowUp' ? 'before' : 'after') });
        }} onClick={() => onSave({ ...metadata, groups: folders.map(f => f.id === folder.id ? { ...f, collapsed: !f.collapsed } : f) })}>
          <span className="folder-state" data-folder-state={folder.collapsed ? 'closed' : 'open'}><Icon name="chevron" size={12} /><Icon name={folder.collapsed ? 'folderClosed' : 'folder'} size={19} /></span><span>{folder.name}</span>
        </button>
      </div>
      {!folder.collapsed && <div className="folder-sessions">{folderSessions(folder.id).map(session => row(session, folder.id))}{folderChildren(folders, folder.id).map(child => folderView(child, depth + 1))}</div>}
    </section>;
  }
  return <>
    <button className="sidebar-backdrop" aria-label="Close sidebar" tabIndex={-1} onClick={onClose} />
    <aside className="sidebar" ref={sidebar}>
      <div className="sidebar-header"><div className="sidebar-brand"><strong>Canvas</strong>{__CANVAS_BUILD_VERSION__ && <>{' '}<span className="sidebar-version">{__CANVAS_BUILD_VERSION__}</span></>}</div><button className="icon-button" aria-label="Collapse sidebar" title={`Toggle sidebar · ${shortcuts.sidebar.label}`} onClick={onClose}><Icon name="panel" /></button>
        {draggedFolder && <div className="folder-root-drop" data-drop-active={rootTarget || undefined} onDragOver={event => {
          if (pending || !event.dataTransfer.types.includes(folderDragType)) return;
          event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setRootTarget(true); setFolderTarget(undefined);
        }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setRootTarget(false); }} onDrop={event => {
          if (pending || !event.dataTransfer.types.includes(folderDragType)) return;
          event.preventDefault(); topFolder(event.dataTransfer.getData(folderDragType)); endDrag();
        }}><Icon name="arrow" size={18} />Move to top level</div>}
      </div>
      <nav ref={tree} aria-label="Sessions" tabIndex={0} onContextMenu={event => openRowMenu(event, { kind: 'tree' })}
        onKeyDown={event => { if (event.target === event.currentTarget && isMenuKey(event)) openRowMenu(event, { kind: 'tree' }); }}
        onDragOver={event => {
          if (pending || !event.dataTransfer.types.includes(folderDragType)) return;
          const target = folderDropAt(event, draggedFolder);
          if (!target || !draggedFolder || dropFolder(folders, draggedFolder, target.id, target.position) === folders) {
            setFolderTarget(undefined);
            return;
          }
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setFolderTarget(old => old?.id === target.id && old.position === target.position ? old : target);
        }}
        onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFolderTarget(undefined); }}
        onDrop={event => {
          if (pending || !event.dataTransfer.types.includes(folderDragType)) return;
          event.preventDefault();
          const id = event.dataTransfer.getData(folderDragType);
          const target = folderDropAt(event, id);
          endDrag();
          if (!target) return;
          const groups = dropFolder(folders, id, target.id, target.position);
          if (groups !== folders) onSave({ ...metadata, groups: target.position === 'inside' ? groups.map(f => f.id === target.id ? { ...f, collapsed: false } : f) : groups });
        }}>
        {sessionDiscovery === 'unavailable' && <div className="session-discovery-status" role="status">Chat list unavailable. Retrying…</div>}
        {folderChildren(folders).map(folder => folderView(folder))}
      </nav>
      {menuVisible && <div className={`menu-panel sidebar-row-context${menuFolder ? ' folder-context' : ''}`} ref={rowPanel} popover="manual" role="group"
        aria-label={menuSession ? 'Chat actions' : menuFolder ? 'Folder actions' : 'Session list actions'}
        onContextMenu={event => event.preventDefault()}
        onKeyDown={event => {
          if (event.target instanceof HTMLInputElement) return;
          if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation(); closeRowMenu(true);
          } else if (event.key === 'Tab') {
            closeRowMenu(true);
          } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
            const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
              (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
            event.preventDefault(); buttons[next]?.focus({ preventScroll: true });
          }
        }}>
        {menuTree && <button disabled={pending} onClick={() => { closeRowMenu(true); onNewFolder(); }}><Icon name="folder" size={16} />New folder</button>}
        {menuSession && <>
          <button onClick={() => { closeRowMenu(true); onRename(menuSession); }}><Icon name="edit" size={16} />Rename</button>
          <button disabled={pending || working.has(menuSession.path)} title="Hide this chat in Canvas without deleting it" onClick={() => { closeRowMenu(); onArchiveChat(menuSession); }}><Icon name="archive" size={16} />Archive chat</button>
          <button className="danger" disabled={pending || working.has(menuSession.path)} title="This may also delete spawned subagent chats" onClick={() => { closeRowMenu(); onDeleteChat(menuSession); }}><Icon name="trash" size={16} />Delete chat</button>
        </>}
        {menuFolder && <>
          <button disabled={pending} onClick={() => { closeRowMenu(true); onNew(menuFolder.id); }}><Icon name="plus" size={16} />New chat</button>
          {menuFolder.id !== UNSORTED && <button onClick={() => { closeRowMenu(true); onRenameFolder(menuFolder); }}><Icon name="edit" size={16} />Rename</button>}
          {menuFolder.id !== UNSORTED && <InlinePreference key={menuFolder.id} label="Working directory" icon={<Icon name="folder" size={16} />} value={menuFolder.cwd ?? homeDirectory}
            maxLength={4096} suggest={loadDirectorySuggestions} save={cwd => onChangeFolderDirectory(menuFolder, cwd)} disabled={pending} validate={cwd => cwd ? undefined : 'Enter a working directory.'} />}
          <button disabled={pending} onClick={() => { closeRowMenu(true); onEditFolderPrompt(menuFolder); }}><Icon name="file" size={16} />Prompt</button>
          {menuFolder.id !== UNSORTED && <button className="danger" disabled={pending} onClick={() => { closeRowMenu(); onDeleteFolder(menuFolder); }}><Icon name="trash" size={16} />Delete folder</button>}
        </>}
      </div>}
      <div className="sidebar-footer">
        {usage && <UsagePanel usage={usage} />}
        <div className="sidebar-footer-controls"><details className="sidebar-settings">
          <summary role="button" aria-label="Settings" title="Settings"><Icon name="settings" /></summary>
          <div className="sidebar-settings-panel" aria-label="Canvas settings">
            <button type="button" className="context-switch" role="switch" aria-checked={contextEnabled}
              onClick={() => onSave({ ...metadata, contextEnabled: !contextEnabled })}>
              <span>Context</span><span className="context-switch-track" aria-hidden="true" />
            </button>
            <button type="button" className="context-switch" role="switch" aria-checked={notePolishEnabled}
              onClick={() => onSave({ ...metadata, notePolishEnabled: !notePolishEnabled })}>
              <span>Auto polish notes</span><span className="context-switch-track" aria-hidden="true" />
            </button>
            {(saveShutdownHook || shutdownHook) && <button type="button" className="context-switch" role="switch" aria-checked={autoShutdownEnabled}
              onClick={() => onSave({ ...metadata, autoShutdownEnabled: !autoShutdownEnabled })}>
              <span>Auto shutdown</span><span className="context-switch-track" aria-hidden="true" />
            </button>}
            <InlinePreference label="VS Code SSH host" value={vscodeSSHHost} emptyLabel="Local" maxLength={253}
              validate={alias => !alias || validVSCodeSSHHost(alias) ? undefined : 'Enter an SSH host alias, not a URL.'}
              save={alias => {
                try { saveVSCodeSSHHost(alias); } catch { throw new Error('Couldn’t save in this browser.'); }
              }} />
            {autoUpdateAvailable && <button type="button" className="context-switch" role="switch" aria-checked={autoUpdateEnabled}
              onClick={() => onSave({ ...metadata, autoUpdateEnabled: !autoUpdateEnabled })}>
              <span>Auto update</span><span className="context-switch-track" aria-hidden="true" />
            </button>}
          </div>
        </details>
        <HooksMenu autoShutdownEnabled={autoShutdownEnabled && !!(saveShutdownHook || shutdownHook)} shutdownHook={shutdownHook} saveShutdownHook={saveShutdownHook} sessionId={sessionId} loadHooks={loadHooks} changeHook={changeHook} pending={pending} />
        <McpMenu key={sessionId} sessionId={sessionId} overrides={metadata.mcpIconOverrides} load={loadMcpServers} save={saveMcpIcon} />
        {autoShutdownEnabled && shutdownDeadline !== undefined && <ShutdownCountdown key={shutdownDeadline} deadline={shutdownDeadline} />}
        </div>
      </div>
    </aside>
  </>;
}

function ShutdownCountdown({ deadline }: { deadline: number }) {
  const [seconds, setSeconds] = useState(() => Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function update() {
      const remaining = Math.max(0, deadline - Date.now());
      setSeconds(Math.ceil(remaining / 1000));
      if (remaining > 0) timer = setTimeout(update, remaining % 1000 || 1000);
    }
    update();
    return () => clearTimeout(timer);
  }, [deadline]);
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' }).format(deadline);
  return <span className="shutdown-countdown" role="timer" aria-label="Time until shutdown" title={time}>
    <Icon name="clock" />{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
  </span>;
}

function InlinePreference({ label, icon, value, emptyLabel = '', maxLength, disabled, validate, save, suggest }: {
  label: string; icon?: ReactNode; value: string; emptyLabel?: string; maxLength: number; disabled?: boolean;
  validate: (value: string) => string | undefined; save: (value: string) => unknown;
  suggest?: (query: string, signal: AbortSignal) => Promise<DirectorySuggestion[]>;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const inFlight = useRef(false);
  const editing = draft !== undefined;
  const [suggestionQuery, setSuggestionQuery] = useState<string>();
  const [suggestions, setSuggestions] = useState<{ query: string; matches: DirectorySuggestion[] }>();
  const [highlight, setHighlight] = useState(-1);
  const openList = !!suggest && editing && !saving && suggestionQuery !== undefined && suggestionQuery === suggestions?.query;
  const matches = openList ? suggestions.matches : [];
  const listId = `${id}-directories`;
  const active = highlight >= 0 && highlight < matches.length ? `${listId}-${highlight}` : undefined;

  useEffect(() => {
    if (!suggest || !editing || suggestionQuery === undefined) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void suggest(suggestionQuery, controller.signal).then(matches => {
        if (!controller.signal.aborted) setSuggestions({ query: suggestionQuery, matches });
      }).catch(() => {});
    }, 140);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [suggest, editing, suggestionQuery]);

  function hideSuggestions() {
    setSuggestionQuery(undefined);
    setSuggestions(undefined);
    setHighlight(-1);
  }
  function complete(path: string) {
    setDraft(path);
    setError('');
    hideSuggestions();
    void submit(path);
  }

  useLayoutEffect(() => {
    if (editing) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  function close(focus: boolean) {
    restoreFocus.current = focus;
    hideSuggestions();
    setDraft(undefined);
    setError('');
  }

  async function submit(candidate = draft) {
    if (candidate === undefined || inFlight.current || disabled) return;
    const next = candidate.trim();
    const invalid = validate(next);
    if (invalid) { setError(invalid); return; }
    if (next === value) { close(true); return; }
    inFlight.current = true;
    setSaving(true);
    setError('');
    try {
      await save(next);
      close(input.current !== null && document.activeElement === input.current);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return <div className="inline-preference">
    {!editing ? <button ref={trigger} type="button" className="inline-preference-row" disabled={disabled} onClick={() => setDraft(value)}
      title={value || emptyLabel} aria-label={`Edit ${label}: ${value || emptyLabel}`}>
      <span className="inline-preference-label">{icon}{label}</span><span>{value || emptyLabel}</span>
    </button> : <form className="inline-preference-row inline-preference-edit" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label htmlFor={id} className="inline-preference-label">{icon}{label}</label>
      <input ref={input} id={id} value={draft} maxLength={maxLength} spellCheck={false} autoComplete="off" autoCapitalize="off"
        placeholder={emptyLabel} readOnly={saving} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}
        role={suggest ? 'combobox' : undefined} aria-autocomplete={suggest ? 'list' : undefined}
        aria-expanded={suggest ? matches.length > 0 : undefined} aria-controls={matches.length ? listId : undefined} aria-activedescendant={active}
        onChange={event => {
          const value = event.currentTarget.value;
          setDraft(value); setError(''); setHighlight(-1);
          if (suggest && suggestionQuery !== value) { setSuggestions(undefined); setSuggestionQuery(value); }
        }}
        onBlur={() => { if (!inFlight.current) close(false); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (suggest && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && !saving) {
            event.preventDefault();
            if (!matches.length) { setSuggestionQuery(draft); return; }
            const index = highlight < 0 ? (event.key === 'ArrowDown' ? 0 : matches.length - 1)
              : (highlight + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
            setHighlight(index);
            document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: 'nearest' });
          } else if (event.key === 'Enter' && active) {
            event.preventDefault();
            complete(matches[highlight].path);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!inFlight.current) close(true);
          }
        }} />
    </form>}
    {matches.length > 0 && <ul className="directory-suggestions" role="listbox" aria-label="Matching directories" id={listId}>
      {matches.map(({ path, name }, index) => <li key={path} id={`${listId}-${index}`} role="option" aria-selected={index === highlight} title={path}
        onPointerDown={event => event.preventDefault()} onClick={() => complete(path)}>
        <Icon name="folder" size={14} /><span>{name}</span>
      </li>)}
    </ul>}
    {error && <span id={`${id}-error`} role="alert">{error}</span>}
  </div>;
}
