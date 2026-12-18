import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';
import { McpIconImage } from './McpServerIcon.tsx';

export type McpServerRow = { name: string; src: string | null };
type Inventory = { servers: McpServerRow[]; fetchedAt: number };
// The menu remounts on chat switches. Keep a small in-memory cache keyed by
// the chat, not a cross-chat fallback that could show the wrong servers.
const inventories = new Map<string | undefined, Inventory>();
function rememberInventory(sessionId: string | undefined, servers: McpServerRow[]) {
  const value = { servers, fetchedAt: Date.now() };
  inventories.delete(sessionId);
  inventories.set(sessionId, value);
  if (inventories.size > 16) inventories.delete(inventories.keys().next().value);
  return value;
}

export function McpMenu({ sessionId, overrides, load, save }: {
  sessionId?: string;
  overrides?: Record<string, string>;
  load: (sessionId: string | undefined, signal?: AbortSignal) => Promise<{ servers: McpServerRow[] }>;
  save: (server: string, src: string | null) => Promise<void>;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const inFlight = useRef<AbortController | undefined>(undefined);
  const fetchedAt = useRef(inventories.get(sessionId)?.fetchedAt ?? 0);
  const [servers, setServers] = useState<McpServerRow[] | undefined>(() => inventories.get(sessionId)?.servers);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Inventory is read-only, scoped to this mounted session, and often waits
  // for native MCP startup. Warm it without blocking the chat or the popover.
  // Reopening presents the last successful inventory immediately.
  const refresh = useCallback(() => {
    if (inFlight.current || (fetchedAt.current && Date.now() - fetchedAt.current < 60_000)) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setError('');
    void load(sessionId, controller.signal).then(({ servers }) => {
      if (controller.signal.aborted) return;
      fetchedAt.current = rememberInventory(sessionId, servers).fetchedAt;
      setServers(servers);
    }, failure => {
      if (!controller.signal.aborted && menu.current?.open)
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

  function close() {
    if (!menu.current) return;
    menu.current.open = false;
    menu.current.querySelector('summary')?.focus();
  }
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

  return <details ref={menu} className="sidebar-mcp" onKeyDown={event => {
    if (event.key === 'Escape' && menu.current?.open) { event.preventDefault(); event.stopPropagation(); close(); }
  }} onToggle={event => {
    const details = event.currentTarget;
    if (!details.open) return;
    const trigger = details.querySelector('summary')!.getBoundingClientRect();
    const panel = details.querySelector<HTMLElement>('.hooks-popover')!;
    panel.style.left = `${Math.max(8, Math.min(trigger.left, innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.bottom = `${innerHeight - trigger.top + 5}px`;
    refresh();
  }}>
    <summary role="button" aria-label="MCP" title="MCP"><Icon name="mcp" /></summary>
    <div className="hooks-popover mcp-popover" aria-label="MCP servers">
      <header><strong>MCP</strong><button type="button" aria-label="Close MCP" onClick={close}>×</button></header>
      <div className="hooks-rows">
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
      </div>
    </div>
  </details>;
}
