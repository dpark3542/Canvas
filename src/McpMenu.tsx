import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';
import { McpIconImage } from './McpServerIcon.tsx';

export type McpServerRow = { name: string; src: string | null };

export function McpMenu({ overrides, load, save }: {
  overrides?: Record<string, string>;
  load: () => Promise<{ servers: McpServerRow[] }>;
  save: (server: string, src: string | null) => Promise<void>;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const generation = useRef(0);
  const [servers, setServers] = useState<McpServerRow[]>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => () => { ++generation.current; }, []);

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
    const id = ++generation.current;
    if (!details.open) return;
    const trigger = details.querySelector('summary')!.getBoundingClientRect();
    const panel = details.querySelector<HTMLElement>('.hooks-popover')!;
    panel.style.left = `${Math.max(8, Math.min(trigger.left, innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.bottom = `${innerHeight - trigger.top + 5}px`;
    setError('');
    setServers(undefined);
    void load().then(({ servers }) => { if (id === generation.current) setServers(servers); }, failure => {
      if (id === generation.current) setError(failure instanceof Error ? failure.message : 'Couldn’t load MCP servers.');
    });
  }}>
    <summary role="button" aria-label="MCP" title="MCP"><Icon name="tool" /></summary>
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
