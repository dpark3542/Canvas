import { ToolRenderingSettings } from './ToolRenderingSettings.tsx';
import { ToolRenderingScope } from './ToolRenderingScope.tsx';
import type { LoadedToolScript } from '../tool-scripts.ts';
import { useBoxFocus } from './box-focus.ts';
import type { CanvasHook, HookAction, HooksView } from '../hooks.ts';
import type { Capability, CapabilitySelection } from '../capabilities.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { browserPreviewCacheBytes, browserPreviewLimit, emptyTranscript, reduceTranscript, sidebarSizes, visibleMessages, type Bookmark, type Bootstrap, type CanvasCommand, type Snapshot, type SessionPreview, type WarmSessionPreview, type SessionItem, type SessionDiscoveryStatus, type Metadata, type Preferences, type CanvasAgentEvent, type Model, type NewChatOptions, type NewChatSettings, type UsageReadout, type Folder, type SessionState, type HistoryPage, type PendingCommandWake, type PromptImage } from '../shared.ts';
import { removeFolder, UNSORTED } from '../folders.ts';
import { Sidebar, sessionTitle } from './Sidebar.tsx';
import { SidebarResize } from './SidebarResize.tsx';
import { RightPane } from './RightPane.tsx';
import { hasUnsentNoteDraft, removeNote } from './Notes.tsx';
import { Conversation, type RewriteRequest } from './Conversation.tsx';
import { Composer } from './Composer.tsx';
import { emptyDraft, getDraft, loadPendingDraft, mergeDrafts, saveDraft, savePendingDraft, type Draft } from './drafts.ts';
import { hasUnsavedPromptDraft, takeUpdateResume, Updater } from './Updater.tsx';
import { GoalCard, GoalDialog } from './Goal.tsx';
import { BackgroundWakeCard, ComposerStatusRow } from './ComposerStatus.tsx';
import { goalSlashCommand, type GoalAction, type ThreadGoal } from '../goals.ts';
import { TextDialog, FolderDialog, FolderPromptDialog, RewriteDialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import { SelectionExpansion } from './selection.ts';
import { matches, shortcuts } from './shortcuts.ts';
import { SessionHeaderTitle } from './SessionHeaderTitle.tsx';
import { ConnectionWarning, type ReconnectState } from './ConnectionWarning.tsx';
import { useUnreadNotifications } from './unreadNotifications.ts';
import { useWorkWakeLock } from './useWorkWakeLock.ts';
import { listenForSessionMouseButtons, SessionHistory } from './sessionHistory.ts';

import { listenForDoubleShift, SearchAll } from './SearchAll.tsx';
import type { SearchDetail, SearchResult } from '../search.ts';
import { loadVSCodeSSHHost, vscodeSSHHostKey } from './workspaceFileLink.ts';

let pendingWrites = 0;
class ApiError extends Error {
  constructor(message: string, readonly admissionUncertain = false) { super(message); }
}
export async function api<T>(path: string, input?: unknown, signal?: AbortSignal): Promise<T> {
  const writes = input !== undefined && path !== '/api/history';
  if (writes) pendingWrites++;
  try {
    const response = await fetch(path, input === undefined ? { signal } : { signal, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' }, body: JSON.stringify(input) });
    const value = await response.json();
    if (!response.ok) throw new ApiError(value?.error || `HTTP ${response.status}`, response.status >= 500 || !value?.error || value.admissionUncertain === true);
    return value;
  } finally { if (writes) pendingWrites--; }
}
const loadMcpServers = (sessionId: string | undefined, signal?: AbortSignal) => api<{ servers: { name: string; src: string | null }[] }>('/api/mcp-servers?' + new URLSearchParams({ session: sessionId ?? '' }), undefined, signal);
const loadHooks = () => api<HooksView>('/api/hooks');
const changeHook = (action: HookAction, hook: CanvasHook, sessionId: string | null) =>
  api<HooksView>('/api/hooks', { action, sessionId, key: hook.key, hash: hook.currentHash });

type Modal = { kind:'goal'; initial?:string; sessionId?:string } | { kind: 'rename'; session: SessionItem } | { kind: 'folder' | 'folder-prompt'; folder: Folder } | ({ kind: 'rewrite'; sessionId: string; revision: string } & RewriteRequest);
const blankView: Snapshot = { state: null, cwd: '', transcript: emptyTranscript(), history: { revision: 'empty', offset: 0 }, runningSessions: [] };
function withoutActiveChat({ cwd, usage, runningSessions, wakePendingSessions }: Snapshot): Snapshot {
  return { ...blankView, cwd, usage, runningSessions, wakePendingSessions };
}
const mobileLayout = '(max-width: 760px)';

const noToolRenderingRules: LoadedToolScript[] = [];
export function App() {
  const [boot, setBoot] = useState<Bootstrap>();
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [metadata, setMetadata] = useState<Metadata>();
  const [vscodeSSHHost, setVSCodeSSHHost] = useState(loadVSCodeSSHHost);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === vscodeSSHHostKey || event.key === null) setVSCodeSSHHost(loadVSCodeSSHHost());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  function saveVSCodeSSHHost(value: string) {
    if (value) localStorage.setItem(vscodeSSHHostKey, value);
    else localStorage.removeItem(vscodeSSHHostKey);
    setVSCodeSSHHost(value);
  }
  const focusRoot = useRef<HTMLDivElement>(null);
  useBoxFocus(focusRoot);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [sessionDiscovery, setSessionDiscovery] = useState<SessionDiscoveryStatus>('loading');
  const [serverView, setView] = useState<Snapshot>(blankView);
  const [deletingPath, setDeletingPath] = useState<string>();
  const view = deletingPath && serverView.state?.sessionFile === deletingPath ? withoutActiveChat(serverView) : serverView;
  const [sessionPreview, setSessionPreview] = useState<SessionPreview>();
  const browserPreviews = useRef(new Map<string, WarmSessionPreview>());
  const browserPreviewSizes = useRef(new Map<string, number>());
  const openingSession = useRef<object & { path: string }>(undefined);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [unconfirmedDrafts, setUnconfirmedDrafts] = useState<Record<string, Draft | null>>({});
  const [followSent, setFollowSent] = useState<{ sessionId: string; turn: number }>();
  const [notice, setNotice] = useState('');
  const [connected, setConnected] = useState(false);
  const [reconnect, setReconnect] = useState<ReconnectState>();
  // Use server-observed work, including turns in chats not currently open.
  useWorkWakeLock(connected && (serverView.transcript.busy || serverView.runningSessions.length > 0));
  const [pending, setPending] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [attachmentReads, setAttachmentReads] = useState(0);
  const restoringRef = useRef(false);
  const [modal, setModal] = useState<Modal>();
  const [models, setModels] = useState<Model[]>([]);
  const [levels, setLevels] = useState<string[]>([]);
  const [reviewLevels, setReviewLevels] = useState<string[]>([]);
  const [newChatOptions, setNewChatOptions] = useState<NewChatOptions>();
  const [newChatSettings, setNewChatSettings] = useState<NewChatSettings>({});
  const [sidebarWidth, setSidebarWidth] = useState<number>();
  const [rightResizeWidth, setRightResizeWidth] = useState<number>();
  const rightResize = useRef({ revision: 0, writes: Promise.resolve() });
  const [viewportWidth, setViewportWidth] = useState(() => document.documentElement.clientWidth);
  const [rightPaneOpen, setRightPaneOpen] = useState(false);
  const [narrow, setNarrow] = useState(() => matchMedia(mobileLayout).matches);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [focused, setFocused] = useState(() => document.visibilityState === 'visible' && document.hasFocus());
  const [annotationFocus, setAnnotationFocus] = useState<{ id: string; request: number }>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocus, setSearchFocus] = useState<{ path: string; key: string }>();
  const [detailSearchFocus, setDetailSearchFocus] = useState<{ path: string; target: SearchDetail }>();
  const finishDetailSearch = useCallback((found: boolean) => {
    setDetailSearchFocus(undefined);
    if (!found) setNotice('This result is no longer available.');
  }, []);
  const finishSearchJump = useCallback((found: boolean) => {
    setSearchFocus(undefined);
    if (!found) setNotice('This message is no longer available.');
  }, []);
  useEffect(() => listenForDoubleShift(() => {
    if (!document.querySelector('dialog[open], .app[inert]') && connected && !pending &&
        !openingSession.current && !restoringRef.current && !sending.current) setSearchOpen(true);
  }), [connected, pending]);
  const sentReceipts = useRef(new Map<string, number>());
  const readLatest = useRef<() => void>(() => {});
  const sending = useRef(false);
  const selection = useRef(new SelectionExpansion());
  useEffect(() => selection.current.listenForClicks(), []);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const detailsToggle = useRef<HTMLButtonElement>(null);
  const desktopFocus = useRef<'sidebar' | 'details'>(undefined);
  const sidebarHidden = narrow ? !mobileSidebarOpen : metadata?.sidebarCollapsed ?? true;
  const drawer = narrow && rightPaneOpen ? 'details' : narrow && mobileSidebarOpen ? 'sidebar' : undefined;
  const previousDrawer = useRef<typeof drawer>(undefined);
  const sessionId = view.state?.sessionId;
  const draftKey = sessionId || `new:${view.cwd || boot?.cwd || ''}`;
  const draft = useMemo(() => getDraft(drafts, draftKey), [drafts, draftKey]);
  const updateDraft = (change: (value: Draft) => Draft) => setDrafts(old => ({ ...old, [draftKey]: change(getDraft(old, draftKey)) }));
  const report = (error: unknown) => setNotice(error instanceof Error ? error.message : String(error));
  // Persist edited drafts even when the server has switched the visible
  // conversation before a pending submit has resolved.
  const savedDrafts = useRef<Record<string, Draft>>({});
  useEffect(() => {
    for (const [key, value] of Object.entries(drafts)) {
      if (savedDrafts.current[key] !== value) saveDraft(key, value);
    }
    savedDrafts.current = drafts;
  }, [drafts]);
  const unconfirmedDraft = !sending.current && (Object.hasOwn(unconfirmedDrafts, draftKey) ? unconfirmedDrafts[draftKey] : loadPendingDraft(draftKey));
  function resolveUnconfirmedDraft(restore: boolean) {
    if (!unconfirmedDraft || sending.current) return;
    if (restore) updateDraft(current => mergeDrafts(unconfirmedDraft, current));
    savePendingDraft(draftKey);
    setUnconfirmedDrafts(previous => ({ ...previous, [draftKey]: null }));
  }
  useEffect(() => {
    const media = matchMedia(mobileLayout);
    const update = () => { setNarrow(media.matches); if (!media.matches) setMobileSidebarOpen(false); };
    const resize = () => setViewportWidth(document.documentElement.clientWidth);
    window.addEventListener('resize', resize);
    media.addEventListener('change', update);
    update();
    return () => {
      window.removeEventListener('resize', resize);
      media.removeEventListener('change', update);
    };
  }, []);
  useLayoutEffect(() => {
    const previous = previousDrawer.current;
    previousDrawer.current = drawer;
    const target = drawer
      ? document.querySelector<HTMLButtonElement>(drawer === 'sidebar' ? '.sidebar-header button' : '.right-pane-header button')
      : narrow && previous ? (previous === 'sidebar' ? sidebarToggle : detailsToggle).current : undefined;
    if (!target) return;
    target.focus();
    if (document.activeElement !== target) {
      // The sidebar may still be hidden at the start of its visibility transition.
      const frame = requestAnimationFrame(() => target.focus());
      return () => cancelAnimationFrame(frame);
    }
  }, [drawer, narrow]);
  useLayoutEffect(() => {
    const panel = desktopFocus.current;
    if (narrow || !panel) return;
    desktopFocus.current = undefined;
    const target = panel === 'sidebar'
      ? sidebarHidden ? sidebarToggle.current : document.querySelector<HTMLButtonElement>('.sidebar-header button')
      : rightPaneOpen ? document.querySelector<HTMLButtonElement>('.right-pane-header button') : detailsToggle.current;
    target?.focus();
    if (target && document.activeElement !== target) {
      const frame = requestAnimationFrame(() => target.focus());
      return () => cancelAnimationFrame(frame);
    }
  }, [narrow, sidebarHidden, rightPaneOpen]);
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
    let liveTimer: ReturnType<typeof setInterval> | undefined;
    let lastLivePacket = 0;
    let streamOpened = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let receivedSnapshot = false;
    let authProbe: AbortController | undefined;
    let disposed = false;
    let refreshing = false;
    let sessionListRevision = 0;
    async function refreshSessions() {
      if (refreshing || disposed) return;
      refreshing = true;
      const revision = sessionListRevision;
      try {
        const value = await api<SessionItem[]>('/api/sessions');
        // A cold cache is not an authoritative empty list. SSE publishes that
        // only after Codex has finished discovery.
        if (!disposed && revision === sessionListRevision && value.length) setSessions(value);
      }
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
      openLiveStream();
      refreshTimer = setInterval(() => { void refreshSessions(); }, 30_000);
      liveTimer = setInterval(recoverLiveStream, 5_000);
      document.addEventListener('visibilitychange', recoverLiveStream);
      window.addEventListener('pageshow', recoverLiveStream);
    }
    function markDisconnected() {
      setConnected(false);
      browserPreviews.current.clear();
      browserPreviewSizes.current.clear();
      setSessionPreview(undefined);
    }
    function cancelRetry() {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      authProbe?.abort();
      authProbe = undefined;
    }
    function scheduleRetry(checkAuth = false) {
      // Own the retry deadline so the countdown is the actual next attempt,
      // not a guess at EventSource's opaque built-in retry interval.
      events?.close();
      events = undefined;
      cancelRetry();
      markDisconnected();
      const delay = Math.min(15, 2 ** Math.min(++attempt, 4)) * 1000;
      setReconnect({ kind: 'waiting', at: Date.now() + delay });
      retryTimer = setTimeout(() => {
        setReconnect({ kind: 'attempting' });
        openLiveStream();
      }, delay);
      if (!checkAuth) return;
      const controller = new AbortController();
      authProbe = controller;
      void fetch('/api/bootstrap', { method: 'HEAD', signal: controller.signal }).then(response => {
        // A restart or bad gateway can also cause EventSource.CLOSED;
        // only a confirmed authentication failure needs a fresh launch URL.
        if (!disposed && !controller.signal.aborted && (response.status === 401 || response.status === 403)) {
          cancelRetry();
          setReconnect({ kind: 'auth' });
        }
      }).catch(() => {});
    }
    function recoverLiveStream() {
      if (disposed || !events || Date.now() - (receivedSnapshot ? lastLivePacket : streamOpened) < (receivedSnapshot ? 30_000 : 10_000)) return;
      if (!receivedSnapshot) { scheduleRetry(); return; }
      if (document.visibilityState !== 'visible') return;
      // Preserve immediate recovery for a silent previously healthy stream.
      markDisconnected();
      setReconnect({ kind: 'attempting' });
      openLiveStream();
    }
    function openLiveStream() {
      cancelRetry();
      events?.close();
      receivedSnapshot = false;
      browserPreviews.current.clear();
      browserPreviewSizes.current.clear();
      const source = new EventSource('/api/events');
      events = source;
      streamOpened = lastLivePacket = Date.now();
      const current = () => !disposed && events === source;
      function listen<T>(name: string, receive: (data: T) => void) {
        source.addEventListener(name, event => {
          if (!current()) return;
          lastLivePacket = Date.now();
          receive(JSON.parse((event as MessageEvent).data));
        });
      }
      listen('heartbeat', () => {});
      const rememberPreview = (item: WarmSessionPreview) => {
        const cache = browserPreviews.current;
        cache.delete(item.preview.path);
        const sizes = browserPreviewSizes.current;
        const size = new TextEncoder().encode(JSON.stringify(item)).byteLength;
        if (size > browserPreviewCacheBytes) { sizes.delete(item.preview.path); return; }
        cache.set(item.preview.path, item);
        sizes.set(item.preview.path, size);
        let total = [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0);
        while (cache.size > browserPreviewLimit || total > browserPreviewCacheBytes) {
          const oldest = cache.keys().next().value!;
          total -= sizes.get(oldest) ?? 0;
          sizes.delete(oldest);
          cache.delete(oldest);
        }
      };
      listen<WarmSessionPreview>('session-warmed', rememberPreview);
      listen<WarmSessionPreview[]>('session-warm-cache', items => items.forEach(rememberPreview));
      listen<string[]>('session-previews-invalidated', paths => {
        for (const path of paths) { browserPreviews.current.delete(path); browserPreviewSizes.current.delete(path); }
        if (paths.includes(openingSession.current?.path ?? '')) setSessionPreview(undefined);
      });
      listen<SessionPreview>('session-preview', preview => {
        if (openingSession.current?.path === preview.path) {
          setSessionPreview(preview);
          setMobileSidebarOpen(false);
        }
      });
      let restoreOnMetadata = false;
      listen<Snapshot>('snapshot', snapshot => {
        const firstSnapshot = !receivedSnapshot;
        receivedSnapshot = true;
        attempt = 0;
        setReconnect(undefined);
        setConnected(true);
        setSessionPreview(undefined);
        setView(snapshot);
        const resumeSession = takeUpdateResume();
        restoreOnMetadata = firstSnapshot && !snapshot.state && !resumeSession;
        if (resumeSession && snapshot.state?.sessionId !== resumeSession) {
          void api('/api/open', { path: resumeSession }).catch(report);
        }
      });
      listen<SessionItem[]>('sessions', sessions => { sessionListRevision++; setSessions(sessions); });
      listen<SessionDiscoveryStatus>('session-discovery', setSessionDiscovery);
      listen<{ threadId: string; goal: ThreadGoal | null; goalUnavailable?: boolean }>('goal', ({ threadId, goal, goalUnavailable }) => setView(v => v.state?.sessionId === threadId ? { ...v, goal, goalUnavailable } : v));
      listen<string[]>('runs', runningSessions => setView(value => ({ ...value, runningSessions })));
      listen<PendingCommandWake[]>('wake-pending', wakePendingSessions => setView(value => ({ ...value, wakePendingSessions })));
      listen<SessionState>('state', state => setView(v => ({ ...v, state })));
      listen<CanvasAgentEvent>('agent', event => setView(v => {
        let state = v.state;
        if (state && event.type === 'session_info_changed') state = { ...state, sessionName: event.name };
        if (state && event.type === 'thinking_level_changed') state = { ...state, thinkingLevel: event.level };
        if (state && event.type === 'queue_update') state = { ...state, pendingMessageCount: event.steering.length + event.followUp.length };
        return { ...v, state, transcript: reduceTranscript(v.transcript, event) };
      }));
      listen<Metadata>('metadata', metadata => {
        setMetadata(metadata);
        if (!restoreOnMetadata) return;
        restoreOnMetadata = false;
        if (metadata.lastSession) void api('/api/restore', {}).catch(error => { if (current()) report(error); });
      });
      listen<string>('notice', setNotice);
      listen<UsageReadout | null>('usage', usage => setView(v => ({ ...v, usage: usage ?? undefined })));
      listen('sessions-changed', () => { void refreshSessions(); });
      source.onerror = () => {
        if (!current()) return;
        scheduleRetry(source.readyState === EventSource.CLOSED);
      };
    }
    void connect().catch(error => { if (!disposed) report(error); });
    return () => {
      disposed = true;
      clearInterval(refreshTimer); clearInterval(liveTimer); cancelRetry(); events?.close();
      document.removeEventListener('visibilitychange', recoverLiveStream);
      window.removeEventListener('pageshow', recoverLiveStream);
    };
  }, []);
  const loadEarlier = useCallback((before: string, signal: AbortSignal) => api<HistoryPage>('/api/history', { sessionId, before }, signal), [sessionId]);
  const modelId = view.state?.model?.id, provider = view.state?.model?.provider;
  useEffect(() => {
    if (sessionId || !connected) return;
    let disposed = false;
    void api<NewChatOptions>('/api/new-chat-options').then(options => { if (!disposed) setNewChatOptions(options); }).catch(() => {});
    return () => { disposed = true; };
  }, [sessionId, connected, view.cwd]);
  const draftModel = newChatSettings.model
    ? newChatOptions?.models.find(item => item.id === newChatSettings.model?.id && item.provider === newChatSettings.model.provider)
    : newChatOptions?.model;
  const draftThinking = newChatSettings.thinkingLevel ?? newChatOptions?.thinkingLevel;
  const composerModel = view.state ? view.state.model : draftModel;
  useEffect(() => {
    setReviewLevels([]);
    if (!sessionId) { setModels([]); setLevels([]); return; }
    let disposed = false;
    const command = <T,>(type: string) => api<T>('/api/command', { sessionId, command: { type } });
    void Promise.all([command<{ models: Model[] }>('get_available_models'), command<{ levels: string[]; reviewLevels: string[] }>('get_available_thinking_levels')]).then(([m, l]) => { if (!disposed) { setModels(m.models); setLevels(l.levels); setReviewLevels(l.reviewLevels); } }).catch(error => { if (!disposed) report(error); });
    return () => { disposed = true; };
  }, [sessionId, modelId, provider]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (matches(event, 'expand') || matches(event, 'shrink')) { if (selection.current.change(matches(event, 'expand') ? 'expand' : 'shrink')) event.preventDefault(); return; }
      if (document.querySelector('dialog[open]')) return;
      if (matches(event, 'dismiss')) {
        // Sidebar's own document listener also dismisses menus. Check the
        // event target/focus rather than only `[open]`, whose attribute may
        // already have been removed by the time this listener runs.
        const target = event.target instanceof Element ? event.target : undefined;
        const focused = document.activeElement instanceof Element ? document.activeElement : undefined;
        const menu = target?.closest<HTMLDetailsElement>('.row-menu') ?? focused?.closest<HTMLDetailsElement>('.row-menu') ?? document.querySelector<HTMLDetailsElement>('.row-menu[open]');
        if (menu) { menu.open = false; event.preventDefault(); return; }
        if (drawer) {
          event.preventDefault();
          if (drawer === 'sidebar') setMobileSidebarOpen(false); else setRightPaneOpen(false);
          return;
        }
        // Native popovers get their own Escape first. Keyboard handling in
        // focused editors and pickers must not also change the work log.
        if (event.repeat || document.querySelector(':popover-open, .annotation-editor, .capability-picker') ||
            target?.closest('select, .session-header-edit')) return;
        const open = [...document.querySelectorAll<HTMLButtonElement>('.conversation :is(.work-log-toggle, .progress-step-toggle[data-step-disclosed])[aria-expanded="true"]')];
        const focusedLog = focused?.closest('.work-log');
        const mostRecent = (buttons: HTMLButtonElement[]) => buttons.reduce<HTMLButtonElement | undefined>((latest, button) =>
          !latest || Number(button.dataset.workOpenedAt ?? 0) >= Number(latest.dataset.workOpenedAt ?? 0) ? button : latest, undefined);
        const control = open.find(button => focused?.closest('.progress-step-toggle') === button) ??
          mostRecent(open.filter(button => button.closest('.work-log') === focusedLog)) ?? mostRecent(open);
        if (control) {
          event.preventDefault();
          control.click();
          if (focusedLog?.contains(control)) control.focus({ preventScroll: true });
        }
      } else if (matches(event, 'sidebar') && metadata) { event.preventDefault(); toggleSidebar(); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [metadata, view.transcript.busy, sessionId, narrow, drawer]);
  const active = view.state?.sessionFile;
  useEffect(() => {
    if (detailSearchFocus?.path === active && detailSearchFocus) setRightPaneOpen(true);
  }, [active, detailSearchFocus]);
  const receipt = active ? metadata?.sessionActivity?.[active] : undefined;
  useLayoutEffect(() => {
    // Re-check actual committed geometry, not a possibly stale "at bottom" bit:
    // a selected/anchored reader must not acknowledge a newly appended reply.
    readLatest.current = () => {
      if (!active || !receipt || receipt.read >= receipt.completed || !focused || view.transcript.busy || modal || drawer || view.error || sentReceipts.current.get(active) === receipt.completed) return;
      const conversation = document.querySelector<HTMLElement>('.conversation');
      if (!conversation || conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight >= 2 || document.querySelector('dialog[open]')) return;
      sentReceipts.current.set(active, receipt.completed);
      void api('/api/read', { path: active, completed: receipt.completed }).catch(error => { if (sentReceipts.current.get(active) === receipt.completed) sentReceipts.current.delete(active); report(error); });
    };
    readLatest.current();
    return () => { readLatest.current = () => {}; };
  }, [active, receipt?.read, receipt?.completed, focused, view.transcript.busy, modal, drawer, view.error]);
  const requestNotificationPermission = useUnreadNotifications(metadata, connected,
    (path, completed) => sentReceipts.current.get(path) === completed,
    path => { if (connected && !openingSession.current && !metadata?.archivedSessions?.includes(path)) resume(path); });
  async function transact(action: () => Promise<unknown>) { setPending(true); setNotice(''); try { await action(); } finally { setPending(false); } }
  function perform(action: () => Promise<unknown>) { void transact(action).catch(report); }
  function deleteChat(session: SessionItem) {
    perform(async () => {
      setDeletingPath(session.path);
      if (narrow && active === session.path) setMobileSidebarOpen(false);
      try {
        await api('/api/delete-chat', { path: session.path });
        removeNote(session.path);
        setSessions(values => values.filter(value => value.path !== session.path));
        setView(value => value.state?.sessionFile === session.path ? withoutActiveChat(value) : value);
      } finally { setDeletingPath(undefined); }
    });
  }
  async function savePreferences(next: Preferences) {
    const previous = metadata!;
    const { mcpIconOverrides: _icons, toolRenderingRules: _rules, ...preferences } = next as Preferences & Pick<Metadata, 'mcpIconOverrides' | 'toolRenderingRules'>;
    setMetadata(current => current && { ...current, ...preferences });
    try { await api('/api/ui', preferences); } catch (error) { setMetadata(previous); report(error); }
  }
  function previewDetailsWidth(width: number) {
    ++rightResize.current.revision;
    setRightResizeWidth(width);
  }
  function saveDetailsWidth(width: number) {
    const resize = rightResize.current;
    const revision = ++resize.revision;
    setRightResizeWidth(width);
    // Serialize commits from rapid keyboard presses; a response to an earlier
    // resize must not clear the preview while a newer drag is in progress.
    resize.writes = resize.writes.then(async () => {
      const saved = await api<{ width: number }>('/api/details-width', { width });
      setMetadata(current => current && { ...current, rightPaneWidth: saved.width });
    }).catch(report).finally(() => {
      if (resize.revision === revision) setRightResizeWidth(undefined);
    });
  }
  function createFolder() {
    if (!metadata || pending || !connected) return;
    const names = new Set(metadata.groups.map(folder => folder.name.toLowerCase()));
    let name = 'New folder';
    for (let number = 2; names.has(name.toLowerCase()); number++) name = `New folder ${number}`;
    perform(() => api('/api/ui', { ...metadata, groups: [...metadata.groups, { id: crypto.randomUUID(), name, collapsed: false }] }));
  }
  function deleteFolder(folder: Folder) {
    if (!metadata) return;
    const id = folder.id;
    perform(() => api('/api/ui', { ...metadata, groups: removeFolder(metadata.groups, id), sessionGroups: Object.fromEntries(Object.entries(metadata.sessionGroups).map(([path, group]) => [path, group === id ? UNSORTED : group])) }));
  }
  function toggleSidebar() {
    if (!metadata) return;
    if (narrow) { setRightPaneOpen(false); setMobileSidebarOpen(open => !open); }
    else void savePreferences({ ...metadata, sidebarCollapsed: !metadata.sidebarCollapsed });
  }
  function toggleSidebarFromButton() {
    if (!narrow) desktopFocus.current = 'sidebar';
    toggleSidebar();
  }
  function toggleDetailsPane() {
    if (!narrow) desktopFocus.current = 'details';
    setRightPaneOpen(open => !open);
  }
  const sessionHistory = useRef<SessionHistory | null>(null);
  const navigation = useRef({ mouse: (_direction: -1 | 1) => {}, pop: (_event: PopStateEvent) => {} });
  const traversingHistory = useRef<{ path: string; timeout?: ReturnType<typeof setTimeout> }>(undefined);
  useLayoutEffect(() => {
    if (!active) return;
    sessionHistory.current ??= new SessionHistory();
    sessionHistory.current.visit(active);
    if (traversingHistory.current?.path === active) {
      clearTimeout(traversingHistory.current.timeout);
      traversingHistory.current = undefined;
    }
  }, [active]);
  useLayoutEffect(() => {
    const blocked = () => !connected || pending || modal || document.querySelector('dialog[open]') || traversingHistory.current || openingSession.current ||
      sending.current || restoringRef.current || document.querySelector<HTMLElement>('.app')?.inert;
    const available = (path: string) => !metadata?.archivedSessions?.includes(path) && sessions.some(session => session.path === path);
    navigation.current = {
      mouse(direction) {
        const trail = sessionHistory.current;
        if (blocked() || !trail || trail.index(history.state) !== trail.current) return;
        const to = trail.next(direction, available);
        if (to !== undefined) history.go(to - trail.current);
      },
      pop(event) {
        const trail = sessionHistory.current;
        const destination = trail?.index(event.state);
        if (!trail || destination === undefined || destination === trail.current) return;
        const from = trail.current;
        const restore = () => {
          if (trail.index(history.state) !== destination) return;
          trail.select(from);
          history.go(from - destination);
        };
        const path = trail.path(destination);
        if (blocked()) {
          history.go(from - destination);
          return;
        }
        if (!available(path)) {
          const next = trail.next(destination < from ? -1 : 1, available, destination);
          history.go((next ?? from) - destination);
          return;
        }
        trail.select(destination);
        if (path === active) return;
        const opening: { path: string; timeout?: ReturnType<typeof setTimeout> } = { path };
        traversingHistory.current = opening;
        perform(async () => {
          try {
            await openSession(path);
            if (narrow) setMobileSidebarOpen(false);
            // Wait for the SSE snapshot even if the HTTP answer came first.
            if (traversingHistory.current === opening) opening.timeout = setTimeout(() => {
              if (traversingHistory.current !== opening) return;
              restore();
              traversingHistory.current = undefined;
            }, 3000);
          } catch (error) {
            if (traversingHistory.current === opening) {
              restore();
              traversingHistory.current = undefined;
            }
            throw error;
          }
        });
      },
    };
  }, [active, connected, pending, modal, metadata, sessions, narrow]);
  useEffect(() => {
    const stop = listenForSessionMouseButtons(direction => navigation.current.mouse(direction));
    const pop = (event: PopStateEvent) => navigation.current.pop(event);
    window.addEventListener('popstate', pop);
    return () => { stop(); window.removeEventListener('popstate', pop); clearTimeout(traversingHistory.current?.timeout); };
  }, []);

  async function openSession(path: string) {
    const opening = { path };
    if (openingSession.current) throw new Error('A conversation change is already in progress.');
    const current = sessions.find(session => session.path === path);
    const warmed = browserPreviews.current.get(path);
    const preview = path !== active && current && !metadata?.archivedSessions?.includes(path) &&
      warmed?.id === current.id && warmed.modified === current.modified
      ? warmed.preview : undefined;
    setSessionPreview(preview);
    openingSession.current = opening;
    try { await api('/api/open', { path }); }
    catch (error) { setSessionPreview(undefined); throw error; }
    finally { if (openingSession.current === opening) openingSession.current = undefined; }
  }

  function resume(path: string) {
    if (pending) return;
    if (path === active && (narrow || view.transcript.busy || !sessions.some(s => s.path === path))) {
      if (narrow) setMobileSidebarOpen(false);
      return;
    }
    perform(async () => { await openSession(path); if (narrow) setMobileSidebarOpen(false); });
  }
  async function createChat(folderId?: string) {
    const settings = !view.state ? newChatSettings : {};
    const result = await api<Pick<Snapshot, 'state'>>('/api/new', { ...settings, ...(folderId ? { folderId } : {}) });
    setNewChatSettings({});
    return result;
  }
  async function changeGoal(change: GoalAction, override?: SessionState) {
    const state = override ?? view.state ?? (change.action === 'set' && boot
      ? (await createChat()).state : null);
    if (!state) throw new Error('No goal in this conversation.');
    try {
      await api('/api/command', { sessionId: state.sessionId, command: { type:'goal', ...change } });
    } catch (error) {
      if (error instanceof Error && /goals feature is disabled/i.test(error.message)) throw new ApiError('Goals are disabled in Codex. Run codex features enable goals, then restart Canvas.', error instanceof ApiError ? error.admissionUncertain : true);
      throw error;
    }
  }
  function showGoal() {
    if (view.goalUnavailable) {
      report(new Error('Goal status is unavailable. Canvas is retrying.'));
      return;
    }
    if (view.goal) {
      const menu = document.querySelector<HTMLDetailsElement>('.goal-details');
      if (menu) { menu.open = true; menu.querySelector('summary')?.focus(); }
    } else {
      setModal({ kind:'goal', sessionId });
    }
  }
  function send() {
    if ((!draft.text.trim() && !draft.annotations.length && !draft.images.length) || pending || restoringRef.current || sending.current || unconfirmedDraft || !connected || !boot) return;
    if (draft.images.length && composerModel?.input && !composerModel.input.includes('image')) return;
    const submitted = draft, originalKey = draftKey;
    const goalCommand = !submitted.images.length && !submitted.annotations.length ? goalSlashCommand(submitted.text) : undefined;
    if (goalCommand?.action === 'show') {
      setDrafts(old => ({ ...old, [originalKey]: emptyDraft() }));
      showGoal();
      return;
    }
    if (!goalCommand) requestNotificationPermission();
    // The draft is no longer editable as soon as this admission begins.
    // Preserve its full contents in the attempt, independent of any new
    // composer text, and never clear by comparing text after a remote reply.
    sending.current = true;
    savePendingDraft(originalKey, submitted);
    saveDraft(originalKey, emptyDraft());
    setDrafts(old => ({ ...old, [originalKey]: emptyDraft() }));
    perform(async () => {
      let destination = originalKey;
      let attempted = false;
      try {
        if (!view.state && goalCommand && goalCommand.action !== 'set') throw new Error('No goal in this conversation.');
        const state = view.state ?? (await createChat()).state;
        if (!state) throw new Error('Could not open the conversation.');
        if (!view.state) {
          destination = state.sessionId;
          savePendingDraft(destination, submitted);
          savePendingDraft(originalKey);
          // The new session can become visible before /api/new returns.
          // Move only fresh edits from the original draft, preserving edits
          // already entered in that new session.
          const key = destination;
          setDrafts(old => ({ ...old, [originalKey]: emptyDraft(),
            [key]: mergeDrafts(getDraft(old, originalKey), getDraft(old, key)) }));
        }
        attempted = true;
        if (goalCommand) await changeGoal(goalCommand, state);
        else {
          await api('/api/command', { sessionId: state.sessionId, command: { type: 'prompt', streamingBehavior: 'steer', message: submitted.text, images: submitted.images.map(({ type, data, mimeType }) => ({ type, data, mimeType })), capabilities: submitted.capabilities, annotations: submitted.annotations.map(({ quote, comment, source, sourceKey, start, end, prefix, suffix, projection }) => ({ quote, comment, source, anchor: { sourceKey, start, end, prefix, suffix, ...(projection ? { projection } : {}) } })) } });
          setFollowSent(previous => ({ sessionId: state.sessionId, turn: (previous?.turn ?? 0) + 1 }));
        }
        savePendingDraft(destination);
      } catch (error) {
        const key = destination;
        if (attempted && (!(error instanceof ApiError) || error.admissionUncertain)) {
          // A lost acknowledgement is not a rejection. Keep the draft
          // recoverable without putting a possibly-sent prompt back in the
          // active composer (and inviting a duplicate on the next Enter).
          setUnconfirmedDrafts(previous => ({ ...previous, [key]: submitted }));
        } else {
          setDrafts(old => ({ ...old, [key]: mergeDrafts(submitted, getDraft(old, key)) }));
          savePendingDraft(key);
        }
        throw error;
      } finally { sending.current = false; }
    });
  }
  function stop() { if (view.state) void api('/api/command', { sessionId: view.state.sessionId, command: { type: 'abort', source: 'button' } }).catch(report); }
  const dequeueDisabled = draft.text || draft.images.length || draft.annotations.length
    ? 'Clear or send your draft before restoring a follow-up.'
    : attachmentReads ? 'Wait for the attachment to finish loading.'
    : pending || !connected ? 'Wait for Canvas to be ready.' : undefined;
  function dequeue(submissionId: string) {
    if (!sessionId || restoringRef.current || dequeueDisabled) return;
    restoringRef.current = true;
    setRestoring(true);
    perform(async () => {
      try {
        const value = await api<{ message: string; images: PromptImage[]; capabilities?: CapabilitySelection[] }>('/api/dequeue', { sessionId, submissionId });
        const images = value.images.map((image, index) => ({
          ...image, id: crypto.randomUUID(), name: `Restored image ${index + 1}`,
        }));
        updateDraft(old => ({
          ...old, text: [old.text, value.message].filter(Boolean).join('\n\n'), capabilities: value.capabilities, images: [...old.images, ...images],
        }));
      } finally {
        restoringRef.current = false;
        setRestoring(false);
      }
    });
  }
  function command(command: CanvasCommand) {
    if (view.state) {
      perform(() => api('/api/command', { sessionId: view.state!.sessionId, command }));
      return;
    }
    if (command.type === 'set_model') {
      const model = newChatOptions?.models.find(item => item.id === command.modelId && item.provider === command.provider);
      if (model) setNewChatSettings(settings => ({
        model: { id: model.id, provider: model.provider },
        thinkingLevel: settings.thinkingLevel && model.levels.includes(settings.thinkingLevel) ? settings.thinkingLevel : model.defaultThinkingLevel,
      }));
    } else if (command.type === 'set_thinking_level') setNewChatSettings(settings => ({ ...settings, thinkingLevel: command.level }));
  }
  const allSessions = (active && !sessions.some(s => s.path === active) ? [{ path: active, id: view.state!.sessionId, cwd: view.cwd, name: view.state!.sessionName, created: new Date().toISOString(), modified: new Date().toISOString(), messageCount: 0, firstMessage: 'New chat' }, ...sessions] : sessions).filter(session => session.path !== deletingPath);
  const selected = allSessions.find(s => s.path === active);
  const previewSession = sessionPreview && sessions.find(session => session.path === sessionPreview.path);
  const title = previewSession ? sessionTitle(previewSession) : view.state?.sessionName || (selected ? sessionTitle(selected) : 'New chat');
  const hasMessages = visibleMessages(view.transcript.messages).length > 0;
  const sessionReview = sessionId ? metadata?.sessionReviews?.[sessionId] : undefined;
  const sessionBookmarks = active ? metadata?.sessionBookmarks[active] ?? [] : [];
  const toggleBookmark = useCallback((bookmark: Bookmark) => {
    if (!active || !metadata) return;
    const existing = metadata.sessionBookmarks[active]?.find(value => value.id === bookmark.id);
    const operation = existing ? { type: 'remove', id: bookmark.id } : { type: 'add', bookmark };
    const change = (current: Metadata | undefined, remove: boolean, entry: Bookmark) => {
      if (!current) return current;
      const list = current.sessionBookmarks[active] ?? [];
      const bookmarks = remove ? list.filter(value => value.id !== entry.id) : list.some(value => value.id === entry.id) ? list : [...list, entry];
      return { ...current, sessionBookmarks: { ...current.sessionBookmarks, [active]: bookmarks } };
    };
    setMetadata(current => change(current, !!existing, bookmark));
    // The server applies one operation to its latest durable list. SSE sends
    // authoritative metadata in write order; don't overwrite it with an older
    // full API response or roll back unrelated saves on failure.
    void api<Metadata>('/api/bookmarks', { path: active, operation }).catch(error => {
      setMetadata(current => change(current, !existing, existing ?? bookmark));
      report(error);
    });
  }, [active, metadata]);
  function openSearchResult(result: SearchResult) {
    setSearchOpen(false);
    const { target, path } = result;
    if (target.kind === 'message') {
      setSearchFocus({ path, key: `${target.role}:id:${encodeURIComponent(target.entryId)}` });
      setDetailSearchFocus(undefined);
    } else {
      setSearchFocus(undefined);
      setDetailSearchFocus({ path, target });
    }
    if (narrow) { setMobileSidebarOpen(false); setRightPaneOpen(false); }
    if (result.path !== active) perform(async () => {
      try { await openSession(result.path); }
      catch (error) { setSearchFocus(undefined); setDetailSearchFocus(undefined); throw error; }
    });
  }
  const openBookmark = useCallback((bookmark: Bookmark) => {
    if (narrow) setRightPaneOpen(false);
    const target = document.querySelector<HTMLElement>(`[data-bookmark-id="${CSS.escape(bookmark.id)}"]`) ??
      [...document.querySelectorAll<HTMLElement>('[data-bookmark-source]')].find(node => node.dataset.bookmarkSource === bookmark.source);
    if (!target) { setNotice('This bookmarked block is not loaded in the current history view.'); return; }
    target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [narrow]);
  const width = sidebarWidth ?? metadata?.sidebarWidth ?? sidebarSizes.left;
  // Leave room for the conversation on narrower desktops without changing the
  // left sidebar limits or overwriting the saved width when the window shrinks.
  const availableRightWidth = Math.floor(viewportWidth - (sidebarHidden ? 48 : width) - 140);
  const rightMax = Math.max(sidebarSizes.min, Math.min(sidebarSizes.max, availableRightWidth));
  const rightWidth = Math.min(rightMax, rightResizeWidth ?? metadata?.rightPaneWidth ?? sidebarSizes.right);
  const pendingWake = connected ? view.wakePendingSessions?.find(wake => wake.sessionId === active) : undefined;
  return <><div ref={focusRoot} className={`app ${sidebarHidden ? 'sidebar-hidden' : ''}${rightPaneOpen ? ' right-pane-open' : ''}`} style={{ '--sidebar-width': `${width}px`, '--right-pane-open-width': `${rightWidth}px` } as CSSProperties}>
    <div className="sidebar-slot" id="session-sidebar" inert={sidebarHidden} aria-hidden={sidebarHidden}>
      {metadata && <Sidebar metadata={metadata} toolRendering={<ToolRenderingSettings rules={metadata.toolRenderingRules ?? noToolRenderingRules} />} loadMcpServers={loadMcpServers} saveMcpIcon={async (server, src) => {
        const saved = await api<Metadata>('/api/mcp-icon', { server, src });
        setMetadata(current => current && { ...current, mcpIconOverrides: saved.mcpIconOverrides });
      }} homeDirectory={boot?.homeDirectory ?? ''} vscodeSSHHost={vscodeSSHHost} saveVSCodeSSHHost={saveVSCodeSSHHost} sessionId={sessionId} loadHooks={loadHooks} changeHook={changeHook} autoUpdateAvailable={boot?.autoUpdateAvailable} updateAvailable={updateAvailable} sessionDiscovery={sessionDiscovery} sessions={allSessions.filter(session => !metadata.archivedSessions?.includes(session.path))} active={active} wakePending={new Set(connected ? view.wakePendingSessions?.map(wake => wake.sessionId) : [])} working={new Set([...view.runningSessions, ...(view.transcript.busy && active ? [active] : [])])} pending={pending || !connected} usage={view.usage} onNew={folderId => perform(async () => { await createChat(folderId); if (narrow) setMobileSidebarOpen(false); })} onResume={resume} onRename={session => setModal({ kind: 'rename', session })} onArchiveChat={session => perform(() => api('/api/archive-chat', { path: session.path }))} onDeleteChat={deleteChat} onDeleteFolder={deleteFolder} onNewFolder={createFolder} onRenameFolder={folder => setModal({ kind: 'folder', folder })} onEditFolderPrompt={folder => setModal({ kind: 'folder-prompt', folder })} onChangeFolderDirectory={(folder, cwd) => api('/api/folder-directory', { folderId: folder.id, cwd })} onSave={value => { void savePreferences(value); }} onClose={toggleSidebarFromButton} />}
    </div>
    {metadata && !narrow && sidebarHidden && <div className="sidebar-rail sidebar-rail-left">
      <button ref={sidebarToggle} className="icon-button" type="button" aria-label="Expand sidebar" aria-expanded={false} aria-controls="session-sidebar" title={`Toggle sidebar · ${shortcuts.sidebar.label}`} onClick={toggleSidebarFromButton}><Icon name="panel" /></button>
    </div>}
    {metadata && !sidebarHidden && !narrow && <SidebarResize width={width} onResize={setSidebarWidth} onCommit={value => { void savePreferences({ ...metadata, sidebarWidth: value }).finally(() => setSidebarWidth(undefined)); }} />}
    <main className={hasMessages || sessionPreview ? undefined : 'new-chat'} inert={!!drawer || !!sessionPreview} aria-busy={sessionPreview ? true : undefined}>
      <header className={`session-header${reconnect ? ' connection-lost' : ''}`}>
        {metadata && narrow && <button ref={sidebarToggle} className="icon-button" aria-label="Expand sidebar" aria-expanded={!sidebarHidden} aria-controls="session-sidebar" title={`Toggle sidebar · ${shortcuts.sidebar.label}`} onClick={toggleSidebar}><Icon name="panel" /></button>}
        {selected && !sessionPreview
          ? <SessionHeaderTitle key={selected.path} title={title} disabled={pending || !connected}
              rename={name => { setNotice(''); return api('/api/rename', { path: selected.path, name }); }} report={report} />
          : <strong title={title}>{title}</strong>}
        {metadata && narrow && <button ref={detailsToggle} className="icon-button right-pane-toggle" type="button" aria-label={rightPaneOpen ? 'Close conversation details' : 'Open conversation details'} aria-expanded={rightPaneOpen} title={rightPaneOpen ? 'Close details' : 'Open details'} onClick={() => setRightPaneOpen(open => !open)}><Icon name="panelRight" /></button>}
        {reconnect ? <ConnectionWarning state={reconnect} /> : !connected && <span className="connection" role="status">Connecting…</span>}
      </header>
      <ToolRenderingScope rules={metadata?.toolRenderingRules ?? noToolRenderingRules}>{sessionPreview
        ? <Conversation mcpIconOverrides={metadata?.mcpIconOverrides} vscodeSSHHost={vscodeSSHHost} key={sessionPreview.history.revision} transcript={sessionPreview.transcript} history={sessionPreview.history} cwd={sessionPreview.cwd}
          onLoadEarlier={async () => { throw new Error('Wait for the conversation to finish loading.'); }} onAddAnnotation={() => {}} onRewrite={() => {}} onReadingChange={() => {}} onAnnotationUnavailable={() => {}} onDequeue={() => {}} />
        : <Conversation mcpIconOverrides={metadata?.mcpIconOverrides} vscodeSSHHost={vscodeSSHHost} key={`${sessionId}:${view.history.revision}:${view.history.offset}`} sessionId={sessionId} reviewAnnotations={sessionReview?.annotations} followSent={followSent?.sessionId === sessionId ? followSent?.turn : undefined} transcript={view.transcript} history={view.history} onLoadEarlier={loadEarlier} cwd={view.cwd || boot?.cwd || ''} annotations={draft.annotations} annotationFocus={annotationFocus} searchFocus={searchFocus?.path === active ? searchFocus?.key : undefined} onSearchFocusDone={finishSearchJump} onAddAnnotation={note => { if (!restoringRef.current) updateDraft(old => ({ ...old, annotations: old.annotations.length < 32 ? [...old.annotations, note] : old.annotations })); }} onSaveAnnotation={(edit, comment) => transact(() => api('/api/rewrite', { sessionId, revision: view.history.revision, position: edit.position, annotation: { index: edit.index, comment } }))} bookmarks={sessionBookmarks} onToggleBookmark={toggleBookmark} onReadingChange={bottom => { if (bottom) queueMicrotask(() => readLatest.current()); }} onAnnotationUnavailable={sent => setNotice(sent ? 'The original excerpt is no longer available in this conversation.' : 'The original excerpt is not retained in this view. Your annotation still includes it and will be sent.')} canRewrite={connected && !pending && !!sessionId} onRewrite={request => { if (sessionId) setModal({ kind: 'rewrite', sessionId, revision: view.history.revision, ...request }); }} onDequeue={dequeue} dequeueDisabled={dequeueDisabled} />}</ToolRenderingScope>
      <div className="composer-area" hidden={!!sessionPreview}>
        {(notice || view.error) && <div className="notice" role="alert"><span>{notice || view.error}</span><button className="icon-button" aria-label="Dismiss notice" onClick={() => { setNotice(''); setView(v => ({ ...v, error: undefined })); }}><Icon name="close" size={16} /></button></div>}
        {unconfirmedDraft && <div className="notice" role="alert">
          <span>Canvas could not confirm whether this message was sent. Check the conversation before restoring the draft.</span>
          <button type="button" onClick={() => resolveUnconfirmedDraft(true)}>Restore draft</button>
          <button type="button" onClick={() => resolveUnconfirmedDraft(false)}>Discard draft</button>
        </div>}
        <Composer key={draftKey} reviewLevel={sessionReview?.thinkingLevel} reviewLevels={reviewLevels}
          onReviewLevel={sessionId ? level => perform(async () => {
            const next = await api<Metadata>('/api/review-thinking-level', { sessionId, level });
            setMetadata(next);
          }) : undefined} statusRows={(view.goal || view.goalUnavailable || pendingWake) && <>
          {view.goalUnavailable ? <ComposerStatusRow label="Goal" status="Goal unavailable" icon={<Icon name="disconnected" size={15} />} summary="Retrying…" /> : view.goal && <GoalCard goal={view.goal} disabled={pending || !connected} onEdit={() => setModal({kind:'goal',initial:view.goal?.objective,sessionId})} onAction={change => perform(() => changeGoal(change))} />}
          {pendingWake && <BackgroundWakeCard wake={pendingWake} activeGoal={view.goal?.status === 'active'} onCancel={itemId => { void api('/api/command', { sessionId: pendingWake.sessionId, command: { type: 'cancel_background', itemId } }).catch(report); }} />}
        </>} loadCapabilities={() => api<Capability[]>('/api/capabilities')} draft={draft} update={updateDraft} busy={view.transcript.busy} pending={pending} sendBlocked={!!unconfirmedDraft} connected={connected} hasMessages={hasMessages} state={view.state} model={composerModel} thinkingLevel={view.state ? view.state.thinkingLevel : draftThinking} models={view.state ? models : newChatOptions?.models ?? []} levels={view.state ? levels : draftModel ? [...new Set([...draftModel.levels, ...(draftThinking ? [draftThinking] : [])])] : []} restoring={restoring} onAttachmentReading={reading => setAttachmentReads(count => count + (reading ? 1 : -1))} onSend={send} onStop={stop} onCommand={command} onError={report} onAnnotation={note => setAnnotationFocus(old => ({ id: note.id, request: (old?.request ?? 0) + 1 }))} />
      </div>
    </main>
    {metadata && !narrow && !rightPaneOpen && <div className="sidebar-rail sidebar-rail-right">
      <button ref={detailsToggle} className="icon-button" type="button" aria-label="Open conversation details" aria-expanded={false} title="Open details" onClick={toggleDetailsPane}><Icon name="panelRight" /></button>
    </div>}
    {metadata && rightPaneOpen && !narrow && <SidebarResize side="right" width={rightWidth} max={rightMax} onResize={previewDetailsWidth} onCommit={saveDetailsWidth} />}
    {drawer === 'details' && <button className="details-backdrop" aria-label="Dismiss conversation details" tabIndex={-1} onClick={() => setRightPaneOpen(false)} />}
    {metadata && rightPaneOpen && !sessionPreview && <RightPane searchFocus={detailSearchFocus?.path === active ? detailSearchFocus?.target : undefined} onSearchFocusDone={finishDetailSearch} sessionId={sessionId} notePolishEnabled={metadata.notePolishEnabled === true} bookmarks={sessionBookmarks} onToggleBookmark={toggleBookmark} onOpenBookmark={openBookmark} onClose={toggleDetailsPane} />}
    {modal?.kind === 'goal' && <GoalDialog initial={modal.initial} onClose={() => setModal(undefined)} onSubmit={objective => transact(() => { if (modal.sessionId !== sessionId) throw new Error('The conversation changed. Open the goal again.'); return changeGoal({action:'set', objective}); })} />}
    {modal?.kind === 'rename' && <TextDialog title="Rename chat" label="Name" initial={sessionTitle(modal.session)} onClose={() => setModal(undefined)} onSubmit={name => api('/api/rename', { path: modal.session.path, name })} />}
    {modal?.kind === 'folder' && metadata && <FolderDialog folder={modal.folder} onClose={() => setModal(undefined)} onSubmit={async name => {
      const folder = modal.folder;
      await api('/api/ui', { ...metadata, groups: metadata.groups.map(f => f.id === folder.id ? { ...f, name } : f) });
    }} />}
    {modal?.kind === 'folder-prompt' && metadata && <FolderPromptDialog folder={modal.folder} initial={metadata.folderPrompts?.[modal.folder.id] ?? ''}
      onClose={() => setModal(undefined)} onSubmit={async prompt => {
        const next = await api<Metadata>('/api/folder-prompt', { folderId: modal.folder.id, prompt });
        setMetadata(next);
      }} />}
    {modal?.kind === 'rewrite' && <RewriteDialog initial={modal.text} onClose={() => setModal(undefined)} onSubmit={text => transact(() => api('/api/rewrite', { sessionId: modal.sessionId, revision: modal.revision, position: modal.position, text }))} />}
  </div>
    {searchOpen && <SearchAll sessions={allSessions} metadata={metadata} onClose={() => setSearchOpen(false)} onChoose={openSearchResult} />}
    <Updater enabled={!!boot} sessionId={sessionId} promptText={draft.text} onAvailable={setUpdateAvailable} isBlocked={() =>
    !connected || pending || searchOpen || pendingWrites > 0 || sending.current || restoringRef.current || attachmentReads > 0 || !!modal || !!document.querySelector('.annotation-editor, .session-header-edit, .canvas-settings-dialog[open] .inline-preference-edit, .sidebar-row-context:popover-open .inline-preference-edit') ||
    // Native workload admission is authoritative on the server, including sleep-only goals.
    !!view.state?.pendingMessageCount || hasUnsentNoteDraft(undefined, metadata?.archivedSessions) ||
    !!unconfirmedDraft || Object.values(unconfirmedDrafts).some(Boolean) || hasUnsavedPromptDraft(draftKey, draft, drafts)
  } />
  </>;
}
