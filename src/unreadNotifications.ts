import { useEffect, useRef, useState } from 'react';
import type { Metadata } from '../shared.ts';

const promptKey = 'canvas.notification-permission-prompted';
const deliveryKey = 'canvas.notified-receipts';
const readReceiptGraceMs = 400;

/** One delivery per receipt across tabs; keep no conversation text in storage. */
async function deliverOnce(path: string, completed: number, deliver: () => boolean) {
  const attempt = () => {
    let delivered: Record<string, number> = Object.create(null);
    try {
      const saved = JSON.parse(localStorage.getItem(deliveryKey) ?? '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        for (const [key, value] of Object.entries(saved)) if (typeof value === 'number') delivered[key] = value;
      }
    } catch { /* This tab can still deliver without persistent deduplication. */ }
    if ((delivered[path] ?? 0) >= completed || !deliver()) return;
    delivered[path] = completed;
    const recent = Object.entries(delivered).sort((a, b) => b[1] - a[1]).slice(0, 128);
    try { localStorage.setItem(deliveryKey, JSON.stringify(Object.fromEntries(recent))); }
    catch { /* Notification already shown. */ }
  };
  if (navigator.locks) await navigator.locks.request(deliveryKey, attempt);
  else attempt();
}

type OpenChat = (path: string) => void;

export function useUnreadNotifications(metadata: Metadata | undefined, connected: boolean,
  alreadyReading: (path: string, completed: number) => boolean, openChat: OpenChat,
): () => void {
  const supported = window.isSecureContext && typeof Notification !== 'undefined';
  const [permission, setPermission] = useState<NotificationPermission>(() => supported ? Notification.permission : 'denied');
  const asked = useRef(false);
  const on = permission === 'granted';
  const latest = useRef({ metadata, connected, on, alreadyReading, openChat });
  latest.current = { metadata, connected, on, alreadyReading, openChat };
  const prior = useRef<NonNullable<Metadata['sessionActivity']> | undefined>(undefined);
  const pending = useRef(new Map<string, { completed: number; timer: ReturnType<typeof setTimeout> }>());
  const open = useRef(new Map<string, { completed: number; notification: Notification }>());

  useEffect(() => {
    if (!supported) return;
    let active = true;
    let status: PermissionStatus | undefined;
    const refresh = () => setPermission(Notification.permission);
    window.addEventListener('focus', refresh);
    void navigator.permissions?.query({ name: 'notifications' }).then(result => {
      if (!active) return;
      status = result; status.addEventListener('change', refresh); refresh();
    }).catch(() => {});
    return () => {
      active = false; status?.removeEventListener('change', refresh);
      window.removeEventListener('focus', refresh);
      for (const { timer } of pending.current.values()) clearTimeout(timer);
      pending.current.clear();
      for (const { notification } of open.current.values()) notification.close();
      open.current.clear();
    };
  }, [supported]);

  useEffect(() => {
    if (!supported || !metadata) return;
    const receipts = metadata.sessionActivity ?? {};
    const previous = prior.current;
    prior.current = receipts;
    const unread = (path: string, completed: number) => {
      const receipt = receipts[path];
      return receipt?.completed === completed && receipt.read < completed && !receipt.notificationSuppressed && !metadata.archivedSessions?.includes(path);
    };
    for (const [path, entry] of pending.current) {
      if (!on || !connected || !unread(path, entry.completed)) {
        clearTimeout(entry.timer); pending.current.delete(path);
      }
    }
    for (const [path, entry] of open.current) {
      if (!on || !unread(path, entry.completed)) {
        entry.notification.close(); open.current.delete(path);
      }
    }
    if (!previous || !on || !connected) return; // Never replay old unread chats on launch or after granting permission.
    for (const [path, { completed }] of Object.entries(receipts)) {
      const newCompletion = completed > (previous[path]?.completed ?? 0);
      const releasedGoal = previous[path]?.completed === completed && previous[path]?.notificationSuppressed;
      if ((!newCompletion && !releasedGoal) || !unread(path, completed) || pending.current.has(path)) continue;
      const timer = setTimeout(() => {
        pending.current.delete(path);
        void (async () => {
          const eligible = () => {
            const state = latest.current;
            const receipt = state.metadata?.sessionActivity?.[path];
            return state.on && state.connected && Notification.permission === 'granted' && receipt?.completed === completed &&
              receipt.read < completed && !receipt.notificationSuppressed && !state.metadata?.archivedSessions?.includes(path) &&
              !state.alreadyReading(path, completed);
          };
          if (!eligible()) return;
          let body = 'New unread chat update';
          try {
            const params = new URLSearchParams({ chat: path, completed: String(completed) });
            const response = await fetch('/api/unread-notification-preview?' + params, { signal: AbortSignal.timeout(1500) });
            if (response.ok) {
              const { preview } = await response.json();
              if (typeof preview === 'string' && preview) body = preview;
            }
          } catch { /* A missing preview must not prevent the notification. */ }
          await deliverOnce(path, completed, () => {
            if (!eligible()) return false;
            try {
              const notification = new Notification('Canvas', { body, tag: `canvas-unread:${path}` });
              open.current.set(path, { completed, notification });
              notification.onclick = () => { window.focus(); latest.current.openChat(path); notification.close(); };
              notification.onclose = () => { if (open.current.get(path)?.notification === notification) open.current.delete(path); };
              return true;
            } catch { return false; }
          });
        })().catch(() => {});
      }, readReceiptGraceMs);
      pending.current.set(path, { completed, timer });
    }
  }, [supported, metadata, connected, on]);

  return () => {
    if (!supported || asked.current || Notification.permission !== 'default' ||
        (navigator.userActivation && !navigator.userActivation.isActive)) return;
    asked.current = true;
    // Ask from the first Send gesture, not on page load. If dismissed, leave
    // further decisions to the browser's site permissions instead of nagging.
    try {
      if (localStorage.getItem(promptKey)) return;
      localStorage.setItem(promptKey, '1');
    } catch { /* At most one attempt in this tab when storage is unavailable. */ }
    try { void Notification.requestPermission().then(setPermission, () => {}); }
    catch { /* Notifications must never block sending the chat message. */ }
  };
}
