import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { loadDraft, type Draft } from './drafts.ts';
import { hasUnsentNoteDraft } from './Notes.tsx';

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

export function hasUnsentDraft(current: Draft, drafts: Record<string, Draft>, archivedSessionIds?: readonly string[]) {
  if (hasDraft(current) || Object.values(drafts).some(hasDraft) || hasUnsentNoteDraft(undefined, archivedSessionIds)) return true;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(draftPrefix) && hasDraft(loadDraft(key.slice(draftPrefix.length)))) return true;
    }
  } catch { /* The live draft remains protected when storage is unavailable. */ }
  return false;
}

type Reply = { phase: 'idle' | 'prepare' | 'updating' | 'ready'; generation?: string; revision: string };

export function Updater({ enabled, isBlocked, sessionId }: { enabled: boolean; isBlocked: () => boolean; sessionId?: string }) {
  const [updating, setUpdating] = useState(false);
  const latest = useRef({ isBlocked, sessionId });
  const overlay = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { latest.current = { isBlocked, sessionId }; });
  useLayoutEffect(() => { if (updating) overlay.current?.focus({ preventScroll: true }); }, [updating]);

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
    const blocked = () => composing || latest.current.isBlocked() || !!app.querySelector('.sidebar-resize[data-resizing]') ||
      !!app.querySelector<HTMLTextAreaElement>('textarea[aria-label="Prompt"]')?.value ||
      !!app.querySelector<HTMLTextAreaElement>('.annotation-editor textarea')?.value ||
      !!app.querySelector<HTMLTextAreaElement>('textarea.private-notes')?.value.trim();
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
      setUpdating(true);
    }
    function unlock() {
      if (!locked) return;
      locked = undefined;
      lockedSession = undefined;
      app!.inert = false;
      setUpdating(false);
      if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
      restoreFocus = undefined;
    }
    function report(leaving = false) {
      return fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' },
        body: JSON.stringify({ id, blocked: leaving || !!locked ? false : blocked(), locked, ...(leaving ? { leaving: true } : {}) }),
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
        revision ??= status.revision;
        if ((status.phase === 'ready' || status.phase === 'idle') && revision !== status.revision) {
          // A suspended tab may miss ready; never reload it over an unsent draft.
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
          lock(status.generation);
        } else {
          unlock();
        }
      } catch { /* Stay locked through a transient disconnect; the launcher owns recovery. */ }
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

  return updating ? <div ref={overlay} className="update-screen" role="dialog" aria-modal="true" aria-label="Updating Canvas" tabIndex={-1}>Updating…</div> : null;
}
