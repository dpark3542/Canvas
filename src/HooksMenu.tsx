import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';
import type { CanvasHook, HookAction, HooksView } from '../hooks.ts';

type Props = {
  sessionId?: string;
  pending: boolean;
  autoShutdownEnabled: boolean;
  shutdownHook?: string;
  saveShutdownHook?: (path: string) => Promise<void>;
  loadHooks: () => Promise<HooksView>;
  changeHook: (action: HookAction, hook: CanvasHook, sessionId: string | null) => Promise<HooksView>;
};

export function HooksMenu({ sessionId, pending, autoShutdownEnabled, shutdownHook, saveShutdownHook, loadHooks, changeHook }: Props) {
  const [view, setView] = useState<{ sessionId?: string; result: HooksView }>();
  const [saving, setSaving] = useState<string>();
  const [error, setError] = useState('');
  const details = useRef<HTMLDetailsElement>(null);
  const generation = useRef(0);
  const result = view?.sessionId === sessionId ? view?.result : undefined;
  async function refresh() {
    const request = ++generation.current;
    try {
      const result = await loadHooks();
      if (request === generation.current) { setView({ sessionId, result }); setError(''); }
    } catch (error) {
      if (request === generation.current) setError(error instanceof Error ? error.message : 'Couldn’t load hooks.');
    }
  }
  useEffect(() => {
    setSaving(undefined);
    if (details.current) details.current.open = false;
    void refresh();
    return () => { ++generation.current; };
  }, [sessionId, loadHooks]);
  async function change(action: HookAction, hook: CanvasHook) {
    if (saving || pending) return;
    const request = ++generation.current;
    setSaving(hook.key);
    setError('');
    try {
      const result = await changeHook(action, hook, sessionId ?? null);
      if (request === generation.current) setView({ sessionId, result });
    } catch (error) {
      if (request === generation.current) {
        setError(error instanceof Error ? error.message : 'Couldn’t update the hook.');
        const current = await loadHooks().catch(() => undefined);
        if (current && request === generation.current) setView({ sessionId, result: current });
      }
    } finally { if (request === generation.current) setSaving(undefined); }
  }
  const hooks = result?.hooks ?? [];
  const needsReview = (hook: CanvasHook) => hook.trust === 'untrusted' || hook.trust === 'modified';
  const count = hooks.filter(needsReview).length;
  return <details className="sidebar-hooks" ref={details} onToggle={event => {
    const menu = event.currentTarget;
    if (!menu.open) return;
    const trigger = menu.querySelector('summary')!.getBoundingClientRect();
    const panel = menu.querySelector<HTMLElement>('.hooks-popover')!;
    panel.style.left = `${Math.max(8, Math.min(trigger.left, innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.bottom = `${innerHeight - trigger.top + 5}px`;
    if (!saving) void refresh();
  }}>
    <summary role="button" title="Hooks" aria-label={count ? `Hooks, ${count} ${count === 1 ? 'needs' : 'need'} review` : 'Hooks'}><Icon name="hook" />{count > 0 && <span className="hook-count" aria-hidden="true">{count}</span>}</summary>
    <div className="hooks-popover" aria-label="Hooks">
      <header><strong>Hooks</strong><button type="button" aria-label="Close hooks" onClick={() => {
        if (details.current) { details.current.open = false; details.current.querySelector('summary')?.focus(); }
      }}>×</button></header>
      <div className="hooks-rows">
        <strong className="hook-section-heading">Codex Hooks</strong>
        {error && <span className="hook-error" role="alert">{error}</span>}
        {!result && !error && <span role="status">Loading…</span>}
        {result && !hooks.length && <span role="status">{result.available ? 'No hooks' : 'Unavailable'}</span>}
        {[...hooks].sort((a, b) => Number(needsReview(b)) - Number(needsReview(a))).map(hook => {
          const review = needsReview(hook);
          const source = hook.source[0]?.toUpperCase() + hook.source.slice(1);
          const event = hook.event[0]?.toUpperCase() + hook.event.slice(1);
          return <section className="hook-row" data-review={review || undefined} key={hook.key} aria-label={`${event} hook`}>
            <div className="hook-heading"><strong>{event}</strong><span className="hook-state">{review ? 'Needs review · Skipped' : hook.trust === 'managed' ? 'Managed' : 'Trusted'}</span></div>
            <div className="hook-source">{source} · <code>{hook.sourcePath}</code></div>
            <code className="hook-command">{hook.handler}</code>
            {hook.matcher && <div className="hook-source">Matcher · <code>{hook.matcher}</code></div>}
            {hook.trust !== 'managed' && <div className="hook-actions">
              {review && hook.canTrust && <button type="button" className="hook-trust" disabled={pending || !!saving} onClick={() => void change('trust', hook)}>Trust</button>}
              <button type="button" className="hook-remove" aria-label="Remove" title="Remove hook" disabled={pending || !!saving}
                onClick={() => void change('remove', hook)}><Icon name="trash" size={16} /></button>
            </div>}
          </section>;
        })}
        {autoShutdownEnabled && <><strong className="hook-section-heading">Canvas Hooks</strong>
        <section className="hook-row" aria-label="Auto-shutdown hook">
          <div className="hook-heading"><strong>Auto-shutdown</strong><span className="hook-state">{shutdownHook ? 'Configured' : 'Not configured'}</span></div>
          {saveShutdownHook ? <ShutdownPath path={shutdownHook ?? ''} save={saveShutdownHook} pending={pending} />
            : shutdownHook && <code className="hook-command">{shutdownHook}</code>}
        </section></>}
      </div>
    </div>
  </details>;
}

function ShutdownPath({ path, save, pending }: { path: string; save: (path: string) => Promise<void>; pending: boolean }) {
  const [value, setValue] = useState(path);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setValue(path); setError(''); }, [path]);
  const disabled = pending || saving;
  return <form className="hook-path" data-unsaved={path !== value || undefined} onSubmit={event => {
    event.preventDefault();
    if (disabled || path === value) return;
    setSaving(true);
    setError('');
    void save(value).catch(error => {
      setError(error instanceof Error ? error.message : 'Couldn’t save the script path.');
    }).finally(() => setSaving(false));
  }}>
    <label htmlFor="canvas-shutdown-path">Script path</label>
    <div className="hook-path-controls">
      <input id="canvas-shutdown-path" type="text" spellCheck={false} autoComplete="off" maxLength={4096}
        value={value} disabled={disabled} onChange={event => { setValue(event.target.value); setError(''); }} />
      <button type="submit" disabled={disabled || value === path}>Save</button>
    </div>
    {error && <span className="hook-error" role="alert">{error}</span>}
  </form>;
}
