import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Dialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import { useHooksSettings } from './HooksMenu.tsx';
import { useMcpSettings } from './McpMenu.tsx';
import './settings.css';

const tabs = ['General', 'Hooks', 'MCP', 'Tool rendering'] as const;
type Tab = typeof tabs[number];

export function Settings({ children, sessionId, pending, loadHooks, changeHook, loadMcpServers, saveMcpIcon, overrides, toolRendering }: Parameters<typeof useHooksSettings>[0] & {
  children: ReactNode;
  loadMcpServers: Parameters<typeof useMcpSettings>[0]['load'];
  saveMcpIcon: Parameters<typeof useMcpSettings>[0]['save'];
  overrides?: Record<string, string>;
  toolRendering?: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('General');
  const hooks = useHooksSettings({ sessionId, pending, loadHooks, changeHook });
  const mcp = useMcpSettings({ sessionId, overrides, load: loadMcpServers, save: saveMcpIcon });
  const content = { General: children, Hooks: hooks.panel, MCP: mcp.panel, 'Tool rendering': toolRendering };
  function choose(next: Tab) {
    if (next === 'Hooks' && tab !== next) hooks.refresh();
    if (next === 'MCP') mcp.refresh();
    setTab(next);
  }
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length : undefined;
    if (next === undefined) return;
    event.preventDefault();
    choose(tabs[next]);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  }
  return <>
    <button className="settings-gear" type="button" title="Settings" aria-label="Settings" aria-haspopup="dialog" aria-expanded={open}
      aria-description={hooks.count ? `${hooks.count} ${hooks.count === 1 ? 'hook needs' : 'hooks need'} review` : undefined}
      onClick={() => { setTab('General'); setOpen(true); }}>
      <Icon name="settings" />
      {hooks.count > 0 && <span className="hook-count" aria-hidden="true">{hooks.count}</span>}
    </button>
    {open && <Dialog title="Settings" className="canvas-settings-dialog" onClose={() => setOpen(false)} dismissOnBackdrop>
      <div className="settings-tabs" role="tablist" aria-label="Settings">
        {tabs.map((name, index) => <button key={name} type="button" role="tab" id={`${id}-tab-${index}`}
          aria-selected={tab === name} aria-controls={`${id}-panel-${index}`} tabIndex={tab === name ? 0 : -1}
          data-dialog-autofocus={name === 'General' ? true : undefined} onClick={() => choose(name)} onKeyDown={event => navigate(event, index)}>
          {name}
        </button>)}
      </div>
      {tabs.map((name, index) => <div key={name} role="tabpanel" id={`${id}-panel-${index}`} aria-labelledby={`${id}-tab-${index}`}
        tabIndex={0} className={name === 'General' ? 'settings-panel settings-general' : 'settings-panel'} hidden={tab !== name}>
        {content[name]}
      </div>)}
    </Dialog>}
  </>;
}
