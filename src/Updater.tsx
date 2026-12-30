import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { loadDraft, type Draft } from './drafts.ts';

const endpoint = '/api/update/status';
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

type Reply = { phase: 'idle' | 'prepare' | 'updating' | 'ready'; generation?: string; revision: string; updateAvailable?: boolean };

export function Updater({ enabled, isBlocked, sessionId, promptText, onAvailable }: {
  enabled: boolean; isBlocked: () => boolean; sessionId?: string; promptText: string; onAvailable: (available: boolean) => void;
}) {
  const [phase, setPhase] = useState<'update'>();
  const latest = useRef({ isBlocked, sessionId, promptText });
  const overlay = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { latest.current = { isBlocked, sessionId, promptText }; });
  useLayoutEffect(() => { if (phase) overlay.current?.focus({ preventScroll: true }); }, [phase]);

  useEffect(() => {
    if (!enabled) return;
    const id = crypto.randomUUID();
    const app = document.querySelector<HTMLElement>('#root > .app');
    if (!app) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let locked: string | undefined;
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
    const blocked = () => {
      const prompt = app.querySelector<HTMLTextAreaElement>('textarea[aria-label="Prompt"]');
      return composing || (!!prompt && prompt.value !== latest.current.promptText) || latest.current.isBlocked() ||
        !!app.querySelector('.sidebar-resize[data-resizing]') ||
        !!app.querySelector<HTMLTextAreaElement>('.annotation-editor textarea')?.value ||
        !!app.querySelector<HTMLTextAreaElement>('textarea.private-notes')?.value.trim();
    };
    function lock(generation: string) {
      if (locked === generation) return;
      if (!locked) {
        lockedSession = latest.current.sessionId;
        if (document.activeElement instanceof HTMLElement) restoreFocus = document.activeElement;
      }
      locked = generation;
      // Make the UI inert synchronously, before acknowledging to the launcher.
      app!.inert = true;
      restoreFocus?.blur();
      setPhase('update');
    }
    function unlock() {
      if (!locked) return;
      locked = undefined;
      lockedSession = undefined;
      app!.inert = false;
      setPhase(undefined);
      if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
      restoreFocus = undefined;
    }
    function report(leaving = false) {
      const busy = !leaving && !locked && blocked();
      return fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' },
        body: JSON.stringify({ id, blocked: busy, locked, ...(leaving ? { leaving: true } : {}) }),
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
        if (reply.status === 404 && !locked) { unavailable = true; return; }
        if (!reply.ok) return;
        const status = await reply.json() as Reply;
        if (stopped || !status || typeof status.revision !== 'string') return;
        onAvailable(status.updateAvailable === true);
        revision ??= status.revision;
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
          if (!locked && !blocked()) { lock(status.generation); delay = 0; }
        } else if (status.phase === 'updating' && status.generation) {
          if (locked || !blocked()) lock(status.generation);
        } else {
          unlock();
        }
      } catch { /* Keep an update lock until the supervisor returns. */ }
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
  }, [enabled, onAvailable]);

  const label = 'Updating Canvas';
  return phase ? <div ref={overlay} className="update-screen" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
    <div className="update-badge"><span className="update-spinner" aria-hidden="true" />{label}</div>
  </div> : null;
}
