import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';
import { McpIconImage } from './McpServerIcon.tsx';

export type McpServerRow = { name: string; src: string | null };
type Inventory = { servers: McpServerRow[]; fetchedAt: number };
// Keep a small in-memory cache keyed by chat. Never fall back to
// inventory from a different chat while loading the current one.
const inventories = new Map<string | undefined, Inventory>();
function rememberInventory(sessionId: string | undefined, servers: McpServerRow[]) {
  const value = { servers, fetchedAt: Date.now() };
  inventories.delete(sessionId);
  inventories.set(sessionId, value);
  if (inventories.size > 16) inventories.delete(inventories.keys().next().value);
  return value;
}

export function useMcpSettings({ sessionId, overrides, load, save }: {
  sessionId?: string;
  overrides?: Record<string, string>;
  load: (sessionId: string | undefined, signal?: AbortSignal) => Promise<{ servers: McpServerRow[] }>;
  save: (server: string, src: string | null) => Promise<void>;
}) {
  const inFlight = useRef<AbortController | undefined>(undefined);
  const [view, setView] = useState<{ sessionId?: string; inventory: Inventory }>();
  const servers = (view?.sessionId === sessionId ? view?.inventory : inventories.get(sessionId))?.servers ?? inventories.get(sessionId)?.servers;
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Inventory is read-only, scoped to this mounted session, and often waits
  // for native MCP startup. Warm it without blocking the chat or Settings.
  // Reopening presents the last successful inventory immediately.
  const refresh = useCallback(() => {
    const cached = inventories.get(sessionId);
    if (inFlight.current || (cached && Date.now() - cached.fetchedAt < 60_000)) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setError('');
    void load(sessionId, controller.signal).then(({ servers }) => {
      if (controller.signal.aborted) return;
      setView({ sessionId, inventory: rememberInventory(sessionId, servers) });
    }, failure => {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : 'Couldn’t load MCP servers.');
    }).finally(() => { if (inFlight.current === controller) inFlight.current = undefined; });
  }, [load, sessionId]);
  useEffect(() => {
    const timer = setTimeout(refresh, 150);
    return () => {
      clearTimeout(timer);
      inFlight.current?.abort();
      inFlight.current = undefined;
    };
  }, [refresh]);

  async function update(server: string, file: File | null) {
    setError('');
    setSaving(true);
    try {
      if (!file) { await save(server, null); return; }
      if (file.size > 24 * 1024 || !/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Choose a PNG, JPEG, or WebP icon (up to 24 KiB).');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const src = `data:${file.type};base64,${btoa(String.fromCharCode(...bytes))}`;
      const image = new Image();
      image.src = src;
      await image.decode().catch(() => { throw new Error('Couldn’t open that image.'); });
      await save(server, src);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Couldn’t save the MCP icon.');
    } finally { setSaving(false); }
  }

  return { refresh, panel: <div className="settings-mcp-rows">
    {error && <span className="hook-error" role="alert">{error}</span>}
    {!servers && !error && <span role="status">Loading…</span>}
    {servers?.length === 0 && <span role="status">No MCP servers</span>}
    {servers?.map(({ name, src }) => {
      const custom = overrides && Object.hasOwn(overrides, name) ? overrides[name] : undefined;
      return <div className="mcp-server-row" key={name}>
        <McpIconImage custom={custom} src={src} />
        <span title={name}>{name}</span>
        <label className="mcp-icon-picker" title="Choose icon">
          <Icon name="image" size={16} />
          <input type="file" accept="image/png,image/jpeg,image/webp" aria-label={`Choose icon for ${name}`} disabled={saving} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void update(name, file);
          }} />
        </label>
        {custom && <button type="button" title="Reset icon" aria-label={`Reset icon for ${name}`} disabled={saving} onClick={() => void update(name, null)}><Icon name="close" size={16} /></button>}
      </div>;
    })}
  </div> };
}
