import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ExtensionDialog } from '../shared.ts';
import { Icon } from './Icon.tsx';

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="dialog-header"><h2 id={titleId}>{title}</h2><button type="button" aria-label="Close dialog" onClick={onClose}><Icon name="close" /></button></div>
    {children}
  </dialog>;
}

export function TextDialog({ title, label, initial, submitLabel = 'Save', onSubmit, onClose }: {
  title: string; label: string; initial: string; submitLabel?: string; onSubmit: (value: string) => Promise<unknown>; onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Dialog title={title} onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => {
      event.preventDefault(); setBusy(true); setError('');
      void onSubmit(value.trim()).then(onClose, e => setError(e.message)).finally(() => setBusy(false));
    }}>
      <label>{label}<input autoFocus required value={value} onChange={event => setValue(event.target.value)} disabled={busy} /></label>
      {title === 'New chat' && <p className="dialog-help">Pi uses this folder for tools, configuration and project instructions. Existing Pi trust decisions apply.</p>}
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="primary" disabled={busy || !value.trim()}>{busy ? 'Please wait…' : submitLabel}</button></div>
    </form>
  </Dialog>;
}

export function ExtensionPrompt({ request, respond }: { request: ExtensionDialog; respond: (value: Record<string, unknown>) => Promise<unknown> }) {
  const [value, setValue] = useState(request.method === 'editor' ? request.prefill ?? '' : request.method === 'select' ? request.options[0] ?? '' : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  function answer(fields: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    void respond({ id: request.id, ...fields }).catch(e => { setError(e.message); setBusy(false); });
  }
  return <Dialog title={request.title} onClose={() => answer({ cancelled: true })}>
    <form onSubmit={event => { event.preventDefault(); answer(request.method === 'confirm' ? { confirmed: true } : { value }); }}>
      {request.method === 'confirm' && <p>{request.message}</p>}
      {request.method === 'select' && <label>Choose<select autoFocus value={value} onChange={event => setValue(event.target.value)}>{request.options.map(option => <option key={option}>{option}</option>)}</select></label>}
      {request.method === 'input' && <label>Response<input autoFocus placeholder={request.placeholder} value={value} onChange={event => setValue(event.target.value)} /></label>}
      {request.method === 'editor' && <label>Response<textarea autoFocus rows={8} value={value} onChange={event => setValue(event.target.value)} /></label>}
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={() => answer(request.method === 'confirm' ? { confirmed: false } : { cancelled: true })}>{request.method === 'confirm' ? 'No' : 'Cancel'}</button><button className="primary" disabled={busy}>{request.method === 'confirm' ? 'Yes' : 'Continue'}</button></div>
    </form>
  </Dialog>;
}
