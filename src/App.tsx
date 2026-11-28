import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RpcCommand, RpcExtensionUIRequest, RpcSessionState } from '@earendil-works/pi-coding-agent';
import {
  emptyTranscript, reduceTranscript, visibleMessages, USAGE_WIDGET, type Bootstrap, type Snapshot, type SessionItem,
  type Metadata, type Preferences, type PiEvent, type Model, type Folder, type SessionState, type HistoryPage,
} from '../shared.ts';
import { Sidebar, sessionTitle } from './Sidebar.tsx';
import { Conversation } from './Conversation.tsx';
import { Dialog, TextDialog, ExtensionPrompt } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import { SelectionExpansion } from './selection.ts';
import { matches, shortcuts } from './shortcuts.ts';

export async function api<T>(path: string, input?: unknown): Promise<T> {
  const response = await fetch(path, input === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' }, body: JSON.stringify(input),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
  return value;
}
type PiCommand = { name: string; description?: string; source: string };
type Modal = { kind: 'new' } | { kind: 'rename'; session: SessionItem } | { kind: 'folder'; folder?: Folder } | { kind: 'switch'; path: string };
const blankView: Snapshot = { state: null, cwd: '', transcript: emptyTranscript(), history: { revision: 'empty', offset: 0 }, dialogs: [], statuses: {}, widgets: {} };

export function App() {
  const [boot, setBoot] = useState<Bootstrap>();
  const [metadata, setMetadata] = useState<Metadata>();
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [view, setView] = useState<Snapshot>(blankView);
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const [connected, setConnected] = useState(false);
  const [pending, setPending] = useState(false);
  const [modal, setModal] = useState<Modal>();
  const [models, setModels] = useState<Model[]>([]);
  const [levels, setLevels] = useState<string[]>([]);
  const [commands, setCommands] = useState<PiCommand[]>([]);
  const composer = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const selection = useRef(new SelectionExpansion());
  const report = (error: unknown) => setNotice(error instanceof Error ? error.message : String(error));

  useEffect(() => {
    let events: EventSource | undefined;
    let disposed = false;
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
      function listen<T>(name: string, receive: (data: T) => void) {
        events!.addEventListener(name, event => { if (!disposed) receive(JSON.parse((event as MessageEvent).data)); });
      }
      listen<Snapshot>('snapshot', setView);
      listen<SessionState>('state', state => setView(v => ({ ...v, state })));
      listen<PiEvent>('pi', event => setView(v => {
        let state = v.state;
        if (state && event.type === 'session_info_changed') state = { ...state, sessionName: event.name };
        if (state && event.type === 'thinking_level_changed') state = { ...state, thinkingLevel: event.level };
        return { ...v, state, transcript: reduceTranscript(v.transcript, event) };
      }));
      listen<Metadata>('metadata', setMetadata);
      listen<string>('notice', setNotice);
      listen<Snapshot['dialogs']>('dialogs', dialogs => setView(v => ({ ...v, dialogs })));
      listen('sessions-changed', () => { void api<SessionItem[]>('/api/sessions').then(value => { if (!disposed) setSessions(value); }).catch(report); });
      listen<RpcExtensionUIRequest>('extension', event => {
        switch (event.method) {
          case 'select': case 'confirm': case 'input': case 'editor':
            setView(v => ({ ...v, dialogs: [...v.dialogs.filter(d => d.id !== event.id), event] })); break;
          case 'notify': setNotice(event.message); break;
          case 'setTitle': document.title = event.title; break;
          case 'set_editor_text': setDraft(event.text); break;
          case 'setStatus': setView(v => {
            const statuses = { ...v.statuses };
            if (event.statusText) statuses[event.statusKey] = event.statusText;
            else delete statuses[event.statusKey];
            return { ...v, statuses };
          }); break;
          case 'setWidget': setView(v => {
            const widgets = { ...v.widgets };
            if (event.widgetLines) widgets[event.widgetKey] = event.widgetLines;
            else delete widgets[event.widgetKey];
            return { ...v, widgets };
          }); break;
        }
      });
      events.onopen = () => setConnected(true);
      events.onerror = () => {
        setConnected(false);
        if (events?.readyState === EventSource.CLOSED) setNotice('Connection closed. Open the launch URL printed by Canvas to reconnect.');
      };
    }
    void connect().catch(error => { if (!disposed) report(error); });
    return () => { disposed = true; events?.close(); };
  }, []);

  const sessionId = view.state?.sessionId;
  const loadEarlier = useCallback((before: string) => api<HistoryPage>('/api/history', { sessionId, before }), [sessionId]);
  const modelId = view.state?.model?.id;
  const provider = view.state?.model?.provider;
  useEffect(() => {
    if (!sessionId) { setModels([]); setLevels([]); setCommands([]); return; }
    let disposed = false;
    const command = <T,>(type: string) => api<T>('/api/command', { sessionId, command: { type } });
    void Promise.all([
      command<{ models: Model[] }>('get_available_models'),
      command<{ levels: string[] }>('get_available_thinking_levels'),
      command<{ commands: PiCommand[] }>('get_commands'),
    ]).then(([m, l, c]) => { if (!disposed) { setModels(m.models); setLevels(l.levels); setCommands(c.commands); } }).catch(error => { if (!disposed) report(error); });
    return () => { disposed = true; };
  }, [sessionId, modelId, provider]);
  useLayoutEffect(() => {
    const textarea = composer.current!;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(220, Math.max(52, textarea.scrollHeight))}px`;
  }, [draft]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (matches(event, 'expand') || matches(event, 'shrink')) {
        if (selection.current.change(matches(event, 'expand') ? 'expand' : 'shrink')) event.preventDefault();
        return;
      }
      if (document.querySelector('dialog[open]')) return;
      if (matches(event, 'sidebar') && metadata) {
        event.preventDefault(); void savePreferences({ ...metadata, sidebarCollapsed: !metadata.sidebarCollapsed });
      } else if (matches(event, 'interrupt') && view.transcript.busy) {
        event.preventDefault(); stop();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [metadata, view.transcript.busy, view.state?.sessionId]);

  async function transact(action: () => Promise<unknown>) {
    setPending(true); setNotice('');
    try { await action(); } finally { setPending(false); }
  }
  function perform(action: () => Promise<unknown>) { void transact(action).catch(report); }
  async function savePreferences(next: Preferences) {
    const previous = metadata!;
    setMetadata({ ...previous, ...next });
    try { await api('/api/ui', next); }
    catch (error) { setMetadata(previous); report(error); }
  }
  function resume(path: string) {
    if (path === view.state?.sessionFile && (view.transcript.busy || !sessions.some(s => s.path === path))) return;
    if (view.transcript.busy || pending) { setModal({ kind: 'switch', path }); return; }
    perform(() => api('/api/open', { path }));
  }
  function send() {
    if (!draft.trim() || pending || view.transcript.busy || sending.current || !connected || !boot) return;
    const message = draft;
    sending.current = true;
    perform(async () => {
      try {
        const state = view.state ?? (await api<Pick<Snapshot, 'state'>>('/api/new', { cwd: view.cwd || boot.cwd })).state!;
        await api('/api/command', { sessionId: state.sessionId, command: { type: 'prompt', message } });
        setDraft(current => current === message ? '' : current);
      } finally { sending.current = false; }
    });
  }
  function stop() {
    if (!view.state) return;
    void api('/api/command', { sessionId: view.state.sessionId, command: { type: 'abort' } }).catch(report);
  }
  function command(command: RpcCommand) {
    if (view.state) perform(() => api('/api/command', { sessionId: view.state!.sessionId, command }));
  }
  async function refresh() { setSessions(await api<SessionItem[]>('/api/sessions')); }

  const active = view.state?.sessionFile;
  const allSessions = active && !sessions.some(s => s.path === active) ? [{
    path: active, id: view.state!.sessionId, cwd: view.cwd, name: view.state!.sessionName,
    created: new Date().toISOString(), modified: new Date().toISOString(), messageCount: 0, firstMessage: 'New chat',
  }, ...sessions] : sessions;
  const selected = allSessions.find(s => s.path === active);
  const title = view.state?.sessionName || (selected ? sessionTitle(selected) : 'New chat');
  const hasMessages = visibleMessages(view.transcript.messages).length > 0;
  const currentModel = view.state?.model;
  const chooseModelValue = currentModel ? JSON.stringify([currentModel.provider, currentModel.id]) : '';
  const modelChoices = currentModel && !models.some(m => m.id === currentModel.id && m.provider === currentModel.provider) ? [currentModel, ...models] : models;

  return <div className={`app ${metadata?.sidebarCollapsed ? 'sidebar-hidden' : ''}`}>
    <div className="sidebar-slot" inert={metadata?.sidebarCollapsed ?? true} aria-hidden={metadata?.sidebarCollapsed ?? true}>
      {metadata && <Sidebar metadata={metadata} sessions={allSessions} active={active} pending={pending || !connected} usage={view.widgets[USAGE_WIDGET]}
        onNew={() => setModal({ kind: 'new' })} onResume={resume} onRename={session => setModal({ kind: 'rename', session })} onFolder={folder => setModal({ kind: 'folder', folder })}
        onSave={value => { void savePreferences(value); }} onRefresh={() => { void refresh().catch(report); }} />}
    </div>
    <main className={hasMessages ? undefined : 'new-chat'}>
      <header className="session-header">
        {metadata?.sidebarCollapsed && <button className="icon-button" aria-label="Expand sidebar" title={`Toggle sidebar · ${shortcuts.sidebar.label}`} onClick={() => void savePreferences({ ...metadata, sidebarCollapsed: false })}><Icon name="panel" /></button>}
        <strong title={title}>{title}</strong>
        {selected && <button className="icon-button" aria-label="Rename current session" title="Rename session" onClick={() => setModal({ kind: 'rename', session: selected })}><Icon name="more" /></button>}
        <span className="connection" role="status">{connected ? '' : boot ? 'Reconnecting…' : 'Connecting…'}</span>
      </header>
      <Conversation key={`${sessionId}:${view.history.revision}:${view.history.offset}`} transcript={view.transcript} history={view.history} onLoadEarlier={loadEarlier} cwd={view.cwd || boot?.cwd || ''} />
      <div className="composer-area">
        {(notice || view.error) && <div className="notice" role="alert"><span>{notice || view.error}</span><button className="icon-button" aria-label="Dismiss notice" onClick={() => { setNotice(''); setView(v => ({ ...v, error: undefined })); }}><Icon name="close" size={15} /></button></div>}
        {Object.entries(view.widgets).filter(([key]) => key !== USAGE_WIDGET).map(([key, lines]) => <div className="extension-widget" key={key}>{lines.join('\n')}</div>)}
        <form className="composer" onSubmit={event => { event.preventDefault(); send(); }}>
          <textarea ref={composer} aria-label="Prompt" aria-description={`Enter to send. Shift+Enter for a new line. ${shortcuts.expand.label} expands selection; ${shortcuts.shrink.label} shrinks it.`} placeholder={hasMessages ? 'Ask for follow-up changes' : 'Ask Pi anything'} value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={event => {
            if (matches(event.nativeEvent, 'send')) { event.preventDefault(); if (!event.repeat) send(); }
          }} />
          <div className="composer-toolbar">
            {commands.length > 0 && <select aria-label="Pi commands" className="command-picker" value="" title="Pi extensions, skills and prompt templates" onChange={event => { setDraft(`/${event.target.value} `); composer.current?.focus(); }}><option value="">+</option>{[...new Set(commands.map(c => c.source))].map(source => <optgroup label={source} key={source}>{commands.filter(c => c.source === source).map(c => <option key={c.name} value={c.name}>{c.name}{c.description ? ` — ${c.description}` : ''}</option>)}</optgroup>)}</select>}
            <span className="activity" role="status"><span className={view.transcript.busy ? 'activity-shimmer' : undefined}>{view.transcript.activity || (pending ? 'Preparing…' : '')}</span></span>
            <div className="model-controls">
              {currentModel ? <span className="select-control"><select aria-label="Model" title="Pi model" disabled={pending || view.transcript.busy || !connected} value={chooseModelValue} onChange={event => {
                const [provider, modelId] = JSON.parse(event.target.value); command({ type: 'set_model', provider, modelId });
              }}>{[...new Set(modelChoices.map(m => m.provider))].map(p => <optgroup label={p} key={p}>{modelChoices.filter(m => m.provider === p).map(m => <option key={m.id} value={JSON.stringify([m.provider, m.id])}>{m.name || m.id}</option>)}</optgroup>)}</select><Icon name="chevron" size={12} /></span> : <span className="model-default">Pi defaults</span>}
              {levels.length > 1 && <span className="select-control"><select aria-label="Thinking level" title="Thinking level" disabled={pending || view.transcript.busy || !connected} value={view.state?.thinkingLevel} onChange={event => command({ type: 'set_thinking_level', level: event.target.value as RpcSessionState['thinkingLevel'] })}>{levels.map(level => <option key={level} value={level}>{level === 'xhigh' ? 'Extra high' : level[0].toUpperCase() + level.slice(1)}</option>)}</select><Icon name="chevron" size={12} /></span>}
            </div>
            {view.transcript.busy || pending ? <button className="send" type="button" aria-label="Interrupt generation" title={`Stop · ${shortcuts.interrupt.label}`} onClick={stop} disabled={!view.state || !connected}><Icon name="stop" size={18} /></button> : <button className="send" type="submit" aria-label="Send prompt" title={`Send · ${shortcuts.send.label}`} disabled={!draft.trim() || !connected}><Icon name="arrow" size={20} /></button>}
          </div>
        </form>
        <div className="composer-hint"><span title={view.cwd || boot?.cwd}><Icon name="folder" size={13} />{(view.cwd || boot?.cwd || '').split(/[\\/]/).filter(Boolean).at(-1)}</span></div>
        {Object.keys(view.statuses).length > 0 && <div className="extension-status">{Object.values(view.statuses).join(' · ')}</div>}
      </div>
    </main>
    {modal?.kind === 'new' && <TextDialog title="New chat" label="Working directory" initial={view.cwd || boot?.cwd || ''} submitLabel="Create chat" onClose={() => setModal(undefined)} onSubmit={cwd => transact(() => api('/api/new', { cwd }))} />}
    {modal?.kind === 'rename' && <TextDialog title="Rename chat" label="Name" initial={sessionTitle(modal.session)} onClose={() => setModal(undefined)} onSubmit={name => api('/api/rename', { path: modal.session.path, name })} />}
    {modal?.kind === 'folder' && <TextDialog title={modal.folder ? 'Rename folder' : 'New folder'} label="Folder name" initial={modal.folder?.name ?? ''} onClose={() => setModal(undefined)} onSubmit={async name => {
      const folder = modal.folder;
      const groups = folder ? metadata!.groups.map(f => f.id === folder.id ? { ...f, name } : f) : [...metadata!.groups, { id: crypto.randomUUID(), name, collapsed: false }];
      const next = await api<Metadata>('/api/ui', { ...metadata, groups }); setMetadata(next);
    }} />}
    {modal?.kind === 'switch' && <Dialog title="Switch chat?" onClose={() => setModal(undefined)}><p>This will interrupt the current response. Pi keeps the partial conversation.</p><div className="dialog-actions"><button onClick={() => setModal(undefined)}>Cancel</button><button className="primary" onClick={() => { perform(() => api('/api/open', { path: modal.path })); setModal(undefined); }}>Interrupt and switch</button></div></Dialog>}
    {view.dialogs[0] && <ExtensionPrompt key={view.dialogs[0].id} request={view.dialogs[0]} respond={value => api('/api/dialog', value)} />}
  </div>;
}
