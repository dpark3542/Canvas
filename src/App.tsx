import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { RpcCommand, RpcExtensionUIRequest } from '@earendil-works/pi-coding-agent';
import { emptyTranscript, reduceTranscript, visibleMessages, USAGE_WIDGET, type Bootstrap, type Snapshot, type SessionItem, type Metadata, type Preferences, type PiEvent, type Model, type Folder, type SessionState, type HistoryPage } from '../shared.ts';
import { folderAncestors, relocateFolder } from '../folders.ts';
import { Sidebar, sessionTitle } from './Sidebar.tsx';
import { SidebarResize } from './SidebarResize.tsx';
import { Conversation, type RewriteRequest } from './Conversation.tsx';
import { Composer } from './Composer.tsx';
import { getDraft, saveDraft, type Draft } from './drafts.ts';
import { Dialog, TextDialog, ExtensionPrompt, FolderDialog, RewriteDialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import { SelectionExpansion } from './selection.ts';
import { matches, shortcuts } from './shortcuts.ts';

export async function api<T>(path: string, input?: unknown): Promise<T> {
  const response = await fetch(path, input === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' }, body: JSON.stringify(input) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
  return value;
}
type Modal = { kind: 'new' } | { kind: 'rename'; session: SessionItem } | { kind: 'folder'; folder?: Folder; parentId?: string } | { kind: 'switch'; path: string } | ({ kind: 'rewrite'; sessionId: string; revision: string } & RewriteRequest);
const blankView: Snapshot = { state: null, cwd: '', transcript: emptyTranscript(), history: { revision: 'empty', offset: 0 }, dialogs: [], statuses: {}, widgets: {} };

export function App() {
  const [boot, setBoot] = useState<Bootstrap>();
  const [metadata, setMetadata] = useState<Metadata>();
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [view, setView] = useState<Snapshot>(blankView);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [notice, setNotice] = useState('');
  const [connected, setConnected] = useState(false);
  const [pending, setPending] = useState(false);
  const [modal, setModal] = useState<Modal>();
  const [models, setModels] = useState<Model[]>([]);
  const [levels, setLevels] = useState<string[]>([]);
  const [sidebarWidth, setSidebarWidth] = useState<number>();
  const [focused, setFocused] = useState(() => document.visibilityState === 'visible' && document.hasFocus());
  const [annotationFocus, setAnnotationFocus] = useState<{ id: string; request: number }>();
  const sentReceipts = useRef(new Map<string, number>());
  const readLatest = useRef<() => void>(() => {});
  const sending = useRef(false);
  const selection = useRef(new SelectionExpansion());
  const sessionId = view.state?.sessionId;
  const draftKey = sessionId || `new:${view.cwd || boot?.cwd || ''}`;
  const currentDraftKey = useRef(draftKey); currentDraftKey.current = draftKey;
  const draft = useMemo(() => getDraft(drafts, draftKey), [drafts, draftKey]);
  const updateDraft = (change: (value: Draft) => Draft) => setDrafts(old => ({ ...old, [draftKey]: change(getDraft(old, draftKey)) }));
  const report = (error: unknown) => setNotice(error instanceof Error ? error.message : String(error));
  useEffect(() => saveDraft(draftKey, draft), [draftKey, draft]);
  useEffect(() => {
    let disposed = false;
    const update = () => { if (!disposed) setFocused(document.visibilityState === 'visible' && document.hasFocus() && !document.querySelector('dialog[open]')); };
    const afterFocus = () => queueMicrotask(update);
    document.addEventListener('visibilitychange', update); document.addEventListener('focusin', afterFocus); document.addEventListener('focusout', afterFocus); window.addEventListener('focus', update); window.addEventListener('blur', update);
    return () => { disposed = true; document.removeEventListener('visibilitychange', update); document.removeEventListener('focusin', afterFocus); document.removeEventListener('focusout', afterFocus); window.removeEventListener('focus', update); window.removeEventListener('blur', update); };
  }, []);
  useEffect(() => {
    let events: EventSource | undefined;
    let refreshTimer: ReturnType<typeof setInterval> | undefined;
    let disposed = false;
    let refreshing = false;
    async function refreshSessions() {
      if (refreshing || disposed) return;
      refreshing = true;
      try { const value = await api<SessionItem[]>('/api/sessions'); if (!disposed) setSessions(value); }
      catch { /* Keep the existing list; SSE shows connection loss separately. */ }
      finally { refreshing = false; }
    }
    async function connect() {
      const token = location.hash.slice(1);
      if (token) {
        const response = await fetch('/api/connect', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Canvas-Request': '1' } });
        history.replaceState(null, '', location.pathname);
        if (!response.ok) throw new Error('Invalid launch URL. Use the private URL printed by Canvas.');
      }
      const initial = await api<Bootstrap>('/api/bootstrap');
      if (disposed) return;
      setBoot(initial); setMetadata(initial.metadata); setSessions(initial.sessions);
      events = new EventSource('/api/events');
      function listen<T>(name: string, receive: (data: T) => void) { events!.addEventListener(name, event => { if (!disposed) receive(JSON.parse((event as MessageEvent).data)); }); }
      listen<Snapshot>('snapshot', setView);
      listen<SessionState>('state', state => setView(v => ({ ...v, state })));
      listen<PiEvent>('pi', event => setView(v => {
        let state = v.state;
        if (state && event.type === 'session_info_changed') state = { ...state, sessionName: event.name };
        if (state && event.type === 'thinking_level_changed') state = { ...state, thinkingLevel: event.level };
        if (state && event.type === 'queue_update') state = { ...state, pendingMessageCount: event.steering.length + event.followUp.length };
        return { ...v, state, transcript: reduceTranscript(v.transcript, event) };
      }));
      listen<Metadata>('metadata', setMetadata);
      listen<string>('notice', setNotice);
      listen<Snapshot['dialogs']>('dialogs', dialogs => setView(v => ({ ...v, dialogs })));
      listen('sessions-changed', () => { void refreshSessions(); });
      refreshTimer = setInterval(() => { void refreshSessions(); }, 30_000);
      listen<RpcExtensionUIRequest & { sessionId?: string }>('extension', event => {
        switch (event.method) {
          case 'select': case 'confirm': case 'input': case 'editor': setView(v => ({ ...v, dialogs: [...v.dialogs.filter(d => d.id !== event.id), event] })); break;
          case 'notify': setNotice(event.message); break;
          case 'setTitle': document.title = event.title; break;
          case 'set_editor_text': setDrafts(old => { const key = event.sessionId || currentDraftKey.current; return { ...old, [key]: { ...getDraft(old, key), text: event.text } }; }); break;
          case 'setStatus': setView(v => { const statuses = { ...v.statuses }; if (event.statusText) statuses[event.statusKey] = event.statusText; else delete statuses[event.statusKey]; return { ...v, statuses }; }); break;
          case 'setWidget': setView(v => { const widgets = { ...v.widgets }; if (event.widgetLines) widgets[event.widgetKey] = event.widgetLines; else delete widgets[event.widgetKey]; return { ...v, widgets }; }); break;
        }
      });
      events.onopen = () => setConnected(true);
      events.onerror = () => { setConnected(false); if (events?.readyState === EventSource.CLOSED) setNotice('Connection closed. Open the launch URL printed by Canvas to reconnect.'); };
    }
    void connect().catch(error => { if (!disposed) report(error); });
    return () => { disposed = true; clearInterval(refreshTimer); events?.close(); };
  }, []);
  const loadEarlier = useCallback((before: string) => api<HistoryPage>('/api/history', { sessionId, before }), [sessionId]);
  const modelId = view.state?.model?.id, provider = view.state?.model?.provider;
  useEffect(() => {
    if (!sessionId) { setModels([]); setLevels([]); return; }
    let disposed = false;
    const command = <T,>(type: string) => api<T>('/api/command', { sessionId, command: { type } });
    void Promise.all([command<{ models: Model[] }>('get_available_models'), command<{ levels: string[] }>('get_available_thinking_levels')]).then(([m, l]) => { if (!disposed) { setModels(m.models); setLevels(l.levels); } }).catch(error => { if (!disposed) report(error); });
    return () => { disposed = true; };
  }, [sessionId, modelId, provider]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (matches(event, 'expand') || matches(event, 'shrink')) { if (selection.current.change(matches(event, 'expand') ? 'expand' : 'shrink')) event.preventDefault(); return; }
      if (document.querySelector('dialog[open]')) return;
      if (matches(event, 'sidebar') && metadata) { event.preventDefault(); void savePreferences({ ...metadata, sidebarCollapsed: !metadata.sidebarCollapsed }); }
      else if (matches(event, 'interrupt') && view.transcript.busy) { event.preventDefault(); stop(); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [metadata, view.transcript.busy, sessionId]);
  const active = view.state?.sessionFile;
  const receipt = active ? metadata?.sessionActivity?.[active] : undefined;
  useLayoutEffect(() => {
    // Re-check actual committed geometry, not a possibly stale "at bottom" bit:
    // a selected/anchored reader must not acknowledge a newly appended reply.
    readLatest.current = () => {
      if (!active || !receipt || receipt.read >= receipt.completed || !focused || view.transcript.busy || modal || view.error || sentReceipts.current.get(active) === receipt.completed) return;
      const conversation = document.querySelector<HTMLElement>('.conversation');
      if (!conversation || conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight >= 2 || document.querySelector('dialog[open]')) return;
      sentReceipts.current.set(active, receipt.completed);
      void api('/api/read', { path: active, completed: receipt.completed }).catch(error => { if (sentReceipts.current.get(active) === receipt.completed) sentReceipts.current.delete(active); report(error); });
    };
    readLatest.current();
    return () => { readLatest.current = () => {}; };
  }, [active, receipt?.read, receipt?.completed, focused, view.transcript.busy, modal, view.error]);
  async function transact(action: () => Promise<unknown>) { setPending(true); setNotice(''); try { await action(); } finally { setPending(false); } }
  function perform(action: () => Promise<unknown>) { void transact(action).catch(report); }
  async function savePreferences(next: Preferences) {
    const previous = metadata!; setMetadata({ ...previous, ...next });
    try { await api('/api/ui', next); } catch (error) { setMetadata(previous); report(error); }
  }
  function resume(path: string) {
    if (path === active && (view.transcript.busy || !sessions.some(s => s.path === path))) return;
    if (view.transcript.busy || pending) { setModal({ kind: 'switch', path }); return; }
    perform(() => api('/api/open', { path }));
  }
  function send() {
    if ((!draft.text.trim() && !draft.annotations.length) || pending || sending.current || !connected || !boot) return;
    if (draft.images.length && view.state?.model?.input && !view.state.model.input.includes('image')) return;
    const submitted = draft, originalKey = draftKey;
    sending.current = true;
    perform(async () => {
      let destination = originalKey;
      try {
        const state = view.state ?? (await api<Pick<Snapshot, 'state'>>('/api/new', { cwd: view.cwd || boot.cwd })).state!;
        if (!view.state) {
          destination = state.sessionId;
          setDrafts(old => { const next = { ...old, [destination]: Object.hasOwn(old, originalKey) ? old[originalKey] : submitted }; delete next[originalKey]; return next; });
          try { localStorage.removeItem(`canvas.draft.${originalKey}`); } catch { /* optional draft cache */ }
        }
        await api('/api/command', { sessionId: state.sessionId, command: { type: 'prompt', streamingBehavior: 'steer', message: submitted.text, images: submitted.images.map(({ type, data, mimeType }) => ({ type, data, mimeType })), annotations: submitted.annotations.map(({ quote, comment, source }) => ({ quote, comment, source })) } });
        const imageIds = new Set(submitted.images.map(image => image.id)), annotationIds = new Set(submitted.annotations.map(note => note.id));
        setDrafts(old => { const current = Object.hasOwn(old, destination) ? old[destination] : submitted; return { ...old, [destination]: { text: current.text === submitted.text ? '' : current.text, images: current.images.filter(image => !imageIds.has(image.id)), annotations: current.annotations.filter(note => !annotationIds.has(note.id)) } }; });
      } finally { sending.current = false; }
    });
  }
  function stop() { if (view.state) void api('/api/command', { sessionId: view.state.sessionId, command: { type: 'abort' } }).catch(report); }
  function command(command: RpcCommand) { if (view.state) perform(() => api('/api/command', { sessionId: view.state!.sessionId, command })); }
  const allSessions = active && !sessions.some(s => s.path === active) ? [{ path: active, id: view.state!.sessionId, cwd: view.cwd, name: view.state!.sessionName, created: new Date().toISOString(), modified: new Date().toISOString(), messageCount: 0, firstMessage: 'New chat' }, ...sessions] : sessions;
  const selected = allSessions.find(s => s.path === active);
  const title = view.state?.sessionName || (selected ? sessionTitle(selected) : 'New chat');
  const hasMessages = visibleMessages(view.transcript.messages).length > 0;
  const width = sidebarWidth ?? metadata?.sidebarWidth ?? 284;
  return <div className={`app ${metadata?.sidebarCollapsed ? 'sidebar-hidden' : ''}`} style={{ '--sidebar-width': `${width}px` } as CSSProperties}>
    <div className="sidebar-slot" inert={metadata?.sidebarCollapsed ?? true} aria-hidden={metadata?.sidebarCollapsed ?? true}>
      {metadata && <Sidebar metadata={metadata} sessions={allSessions} active={active} working={view.transcript.busy ? active : undefined} pending={pending || !connected} usage={view.widgets[USAGE_WIDGET]} onNew={() => setModal({ kind: 'new' })} onResume={resume} onRename={session => setModal({ kind: 'rename', session })} onFolder={(folder, parentId) => setModal({ kind: 'folder', folder, parentId })} onSave={value => { void savePreferences(value); }} />}
    </div>
    {metadata && !metadata.sidebarCollapsed && <SidebarResize width={width} onResize={setSidebarWidth} onCommit={value => { void savePreferences({ ...metadata, sidebarWidth: value }).finally(() => setSidebarWidth(undefined)); }} />}
    <main className={hasMessages ? undefined : 'new-chat'}>
      <header className="session-header">
        {metadata?.sidebarCollapsed && <button className="icon-button" aria-label="Expand sidebar" title={`Toggle sidebar · ${shortcuts.sidebar.label}`} onClick={() => void savePreferences({ ...metadata, sidebarCollapsed: false })}><Icon name="panel" /></button>}
        <strong title={title}>{title}</strong>
        {selected && <button className="icon-button" aria-label="Rename current session" title="Rename session" onClick={() => setModal({ kind: 'rename', session: selected })}><Icon name="more" /></button>}
        <span className="connection" role="status">{connected ? '' : boot ? 'Reconnecting…' : 'Connecting…'}</span>
      </header>
      <Conversation key={`${sessionId}:${view.history.revision}:${view.history.offset}`} transcript={view.transcript} history={view.history} onLoadEarlier={loadEarlier} cwd={view.cwd || boot?.cwd || ''} annotations={draft.annotations} annotationFocus={annotationFocus} onAddAnnotation={note => updateDraft(old => ({ ...old, annotations: old.annotations.length < 32 ? [...old.annotations, note] : old.annotations }))} onReadingChange={bottom => { if (bottom) queueMicrotask(() => readLatest.current()); }} onAnnotationUnavailable={() => setNotice('The original excerpt is not retained in this view. Your annotation still includes it and will be sent.')} canRewrite={connected && !pending && !view.transcript.busy && !!sessionId} onRewrite={request => { if (sessionId) setModal({ kind: 'rewrite', sessionId, revision: view.history.revision, ...request }); }} />
      <div className="composer-area">
        {(notice || view.error) && <div className="notice" role="alert"><span>{notice || view.error}</span><button className="icon-button" aria-label="Dismiss notice" onClick={() => { setNotice(''); setView(v => ({ ...v, error: undefined })); }}><Icon name="close" size={16} /></button></div>}
        {Object.entries(view.widgets).filter(([key]) => key !== USAGE_WIDGET).map(([key, lines]) => <div className="extension-widget" key={key}>{lines.join('\n')}</div>)}
        <Composer key={draftKey} draft={draft} update={updateDraft} busy={view.transcript.busy} pending={pending} connected={connected} hasMessages={hasMessages} state={view.state} models={models} levels={levels} onSend={send} onStop={stop} onCommand={command} onError={report} onAnnotation={note => setAnnotationFocus(old => ({ id: note.id, request: (old?.request ?? 0) + 1 }))} />
        {Object.keys(view.statuses).length > 0 && <div className="extension-status">{Object.values(view.statuses).join(' · ')}</div>}
      </div>
    </main>
    {modal?.kind === 'new' && <TextDialog title="New chat" label="Working directory" initial={view.cwd || boot?.cwd || ''} submitLabel="Create chat" onClose={() => setModal(undefined)} onSubmit={cwd => transact(() => api('/api/new', { cwd }))} />}
    {modal?.kind === 'rename' && <TextDialog title="Rename chat" label="Name" initial={sessionTitle(modal.session)} onClose={() => setModal(undefined)} onSubmit={name => api('/api/rename', { path: modal.session.path, name })} />}
    {modal?.kind === 'folder' && metadata && <FolderDialog groups={metadata.groups} folder={modal.folder} parentId={modal.parentId} onClose={() => setModal(undefined)} onSubmit={async (name, parentId) => {
      const folder = modal.folder;
      const groups = folder ? (folder.parentId === parentId ? metadata.groups : relocateFolder(metadata.groups, folder.id, parentId)).map(f => f.id === folder.id ? { ...f, name } : f) : [...metadata.groups, { id: crypto.randomUUID(), name, collapsed: false, parentId }];
      const ancestors = new Set(parentId ? [parentId, ...folderAncestors(groups, parentId)] : []);
      await api('/api/ui', { ...metadata, groups: groups.map(f => ancestors.has(f.id) ? { ...f, collapsed: false } : f) });
    }} />}
    {modal?.kind === 'rewrite' && <RewriteDialog initial={modal.text} onClose={() => setModal(undefined)} onSubmit={text => transact(() => api('/api/rewrite', { sessionId: modal.sessionId, revision: modal.revision, position: modal.position, text }))} />}
    {modal?.kind === 'switch' && <Dialog title="Switch chat?" onClose={() => setModal(undefined)}><p>This will interrupt the current response. Pi keeps the partial conversation.</p><div className="dialog-actions"><button onClick={() => setModal(undefined)}>Cancel</button><button className="primary" onClick={() => { perform(() => api('/api/open', { path: modal.path })); setModal(undefined); }}>Interrupt and switch</button></div></Dialog>}
    {view.dialogs[0] && <ExtensionPrompt key={view.dialogs[0].id} request={view.dialogs[0]} respond={value => api('/api/dialog', value)} />}
  </div>;
}
