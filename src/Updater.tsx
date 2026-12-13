import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { loadDraft, type Draft } from './drafts.ts';

const endpoint = '/api/update/status';
const draftPrefix = 'canvas.draft.';
export const updateResumeKey = 'canvas.update.resume';

export function takeUpdateResume() {
  try {
    const session = sessionStorage.getItem(updateResumeKey);
    sessionStorage.removeItem(updateResumeKey);
    return session;
  } catch { return null; }
}
const hasDraft = (draft: Draft) => !!(draft.text || draft.images.length || draft.annotations.length);

export function hasUnsavedPromptDraft(key: string, current: Draft, drafts: Record<string, Draft>) {
  const differsFromStorage = (key: string, draft: Draft) => {
    if (draft.images.length) return true; // Pending images only live in memory.
    if (!hasDraft(draft)) return false;
    const saved = loadDraft(key);
    return draft.text !== saved.text || JSON.stringify(draft.annotations) !== JSON.stringify(saved.annotations) ||
      JSON.stringify(draft.capabilities ?? []) !== JSON.stringify(saved.capabilities ?? []);
  };
  return differsFromStorage(key, current) ||
    Object.entries(drafts).some(([id, draft]) => id !== key && differsFromStorage(id, draft));
}

export function hasUnsentPromptDraft(current: Draft, drafts: Record<string, Draft>) {
  if (hasDraft(current) || Object.values(drafts).some(hasDraft)) return true;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(draftPrefix) && hasDraft(loadDraft(key.slice(draftPrefix.length)))) return true;
    }
  } catch { /* The live draft remains protected when storage is unavailable. */ }
  return false;
}

type Reply = { phase: 'idle' | 'prepare' | 'updating' | 'stopping' | 'ready'; shutdown?: boolean; shutdownDeadline?: number | null; generation?: string; revision: string };

export function Updater({ enabled, isBlocked, sessionId, promptText, onShutdownDeadline }: {
  enabled: boolean; isBlocked: (shutdown: boolean) => boolean; sessionId?: string; promptText: string; onShutdownDeadline?: (deadline?: number) => void;
}) {
  const [phase, setPhase] = useState<'update' | 'shutdown' | 'disconnected'>();
  const latest = useRef({ isBlocked, sessionId, promptText, onShutdownDeadline });
  const overlay = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { latest.current = { isBlocked, sessionId, promptText, onShutdownDeadline }; });
  useLayoutEffect(() => { if (phase) overlay.current?.focus({ preventScroll: true }); }, [phase]);

  useEffect(() => {
    if (!enabled) return;
    const id = crypto.randomUUID();
    const app = document.querySelector<HTMLElement>('#root > .app');
    if (!app) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let locked: string | undefined;
    let shuttingDown = false;
    let revision: string | undefined;
    let lockedSession: string | undefined;
    let restoreFocus: HTMLElement | undefined;
    let composing = false;
    let polling = false;
    let stopped = false;
    let unavailable = false;
    const controller = new AbortController();
    const beginComposition = () => { composing = true; };
    const endComposition = () => { composing = false; };
    const blockInteraction = (event: Event) => {
      if (!locked) return;
      if (event.cancelable) event.preventDefault();
      event.stopImmediatePropagation();
    };
    const interactionEvents = ['keydown', 'keyup', 'beforeinput', 'paste', 'pointerdown', 'click', 'contextmenu', 'wheel', 'touchmove', 'drop'];
    interactionEvents.forEach(type => window.addEventListener(type, blockInteraction, { capture: true, passive: false }));
    document.addEventListener('compositionstart', beginComposition, true);
    document.addEventListener('compositionend', endComposition, true);
    const blocked = (shutdown = false) => {
      const prompt = app.querySelector<HTMLTextAreaElement>('textarea[aria-label="Prompt"]');
      return composing || (!!prompt && prompt.value !== latest.current.promptText) || latest.current.isBlocked(shutdown) ||
        !!app.querySelector('.sidebar-resize[data-resizing]') ||
        !!app.querySelector<HTMLTextAreaElement>('.annotation-editor textarea')?.value ||
        !!app.querySelector<HTMLTextAreaElement>('textarea.private-notes')?.value.trim();
    };
    function lock(generation: string, shutdown = false) {
      if (locked === generation) return;
      if (!locked) {
        lockedSession = latest.current.sessionId;
        if (document.activeElement instanceof HTMLElement) restoreFocus = document.activeElement;
      }
      locked = generation;
      // Make the UI inert synchronously, before acknowledging to the launcher.
      app!.inert = true;
      restoreFocus?.blur();
      shuttingDown = shutdown;
      setPhase(shutdown ? 'shutdown' : 'update');
    }
    function unlock() {
      if (!locked) return;
      locked = undefined;
      lockedSession = undefined;
      app!.inert = false;
      shuttingDown = false;
      setPhase(undefined);
      if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
      restoreFocus = undefined;
    }
    function report(leaving = false) {
      const busy = !leaving && !locked && blocked();
      return fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' },
        body: JSON.stringify({ id, blocked: busy, shutdownBlocked: busy || (!leaving && !locked && blocked(true)), locked, ...(leaving ? { leaving: true } : {}) }),
        ...(leaving ? { keepalive: true } : { signal: controller.signal }),
      });
    }
    async function poll() {
      if (polling || stopped || unavailable) return;
      polling = true;
      clearTimeout(timer);
      let delay = 1_000;
      try {
        const reply = await report();
        if (stopped) return;
        if (!reply.ok) latest.current.onShutdownDeadline?.(undefined);
        if (reply.status === 404 && !locked) { unavailable = true; return; }
        if (!reply.ok) return;
        const status = await reply.json() as Reply;
        if (stopped || !status || typeof status.revision !== 'string') return;
        latest.current.onShutdownDeadline?.(!status.shutdown && typeof status.shutdownDeadline === 'number' && Number.isFinite(status.shutdownDeadline)
          ? status.shutdownDeadline : undefined);
        revision ??= status.revision;
        if (locked && shuttingDown && status.shutdown) setPhase('shutdown');
        if ((status.phase === 'ready' || status.phase === 'idle') && revision !== status.revision) {
          // A suspended tab may miss ready; only reload when its draft can be restored.
          if (locked || !blocked()) {
            stopped = true;
            try {
              const previousSession = locked ? lockedSession : latest.current.sessionId;
              if (previousSession) sessionStorage.setItem(updateResumeKey, previousSession);
              else sessionStorage.removeItem(updateResumeKey);
            } catch { /* Reload still works where browser storage is disabled. */ }
            location.reload();
          }
        } else if (status.phase === 'prepare' && status.generation) {
          if (locked && locked !== status.generation) unlock();
          if (!locked && !blocked(status.shutdown)) { lock(status.generation, status.shutdown); delay = 0; }
        } else if ((status.phase === 'updating' || status.phase === 'stopping') && status.generation) {
          if (status.shutdown || locked || !blocked()) lock(status.generation, status.shutdown);
        } else {
          unlock();
        }
      } catch {
        if (!stopped) latest.current.onShutdownDeadline?.(undefined);
        // Keep the page locked until the supervisor returns or Canvas is relaunched.
        if (!stopped && locked && shuttingDown) setPhase('disconnected');
      }
      finally {
        polling = false;
        if (!stopped && !unavailable) timer = setTimeout(() => { void poll(); }, delay);
      }
    }
    function leave() { if (!unavailable) void report(true).catch(() => {}); }
    function returnToPage(event: PageTransitionEvent) { if (event.persisted) void poll(); }
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', returnToPage);
    void poll();
    return () => {
      stopped = true; controller.abort(); clearTimeout(timer);
      unlock();
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', returnToPage);
      document.removeEventListener('compositionstart', beginComposition, true);
      document.removeEventListener('compositionend', endComposition, true);
      interactionEvents.forEach(type => window.removeEventListener(type, blockInteraction, true));
    };
  }, [enabled]);

  const label = phase === 'update' ? 'Updating Canvas' : phase === 'shutdown' ? 'Stopping Canvas' : 'Canvas disconnected';
  return phase ? <div ref={overlay} className="update-screen" data-phase={phase} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
    {phase === 'update' ? <div className="update-badge"><span className="update-spinner" aria-hidden="true" />{label}</div> : phase === 'shutdown' ? 'Stopping…' : label}
  </div> : null;
}
