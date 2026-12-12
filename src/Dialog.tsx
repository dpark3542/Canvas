import { useLayoutEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Folder } from '../shared.ts';
import { folderPromptLimit } from '../folders.ts';
import { Icon } from './Icon.tsx';

export function Dialog({ title, onClose, children, className, hideHeader = false, dismissOnBackdrop = false }: {
  title: string; onClose: () => void; children: ReactNode; className?: string; hideHeader?: boolean; dismissOnBackdrop?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // React autoFocus would run before the native dialog becomes focusable.
    dialog.querySelector<HTMLElement>('[data-dialog-autofocus]')?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={className} aria-label={hideHeader ? title : undefined} aria-labelledby={hideHeader ? undefined : titleId}
    onPointerDown={event => { if (dismissOnBackdrop && event.target === event.currentTarget) onClose(); }}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    {!hideHeader && <div className="dialog-header"><h2 id={titleId}>{title}</h2><button type="button" aria-label="Close dialog" onClick={onClose}><Icon name="close" /></button></div>}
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
      <label>{label}<input data-dialog-autofocus required value={value} onChange={event => setValue(event.target.value)} disabled={busy} /></label>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="primary" disabled={busy || !value.trim()}>{busy ? 'Please wait…' : submitLabel}</button></div>
    </form>
  </Dialog>;
}

export function FolderDialog({ folder, onSubmit, onClose }: {
  folder: Folder; onSubmit: (name: string) => Promise<unknown>; onClose: () => void;
}) {
  const [name, setName] = useState(folder.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Dialog title="Rename folder" onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); setBusy(true); setError(''); void onSubmit(name.trim()).then(onClose, e => setError(e.message)).finally(() => setBusy(false)); }}>
      <label>Folder name<input data-dialog-autofocus required maxLength={200} value={name} onChange={event => setName(event.target.value)} disabled={busy} /></label>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="primary" disabled={busy || !name.trim()}>{busy ? 'Please wait…' : 'Save'}</button></div>
    </form>
  </Dialog>;
}

export function FolderPromptDialog({ folder, initial, onSubmit, onClose }: {
  folder: Folder; initial: string; onSubmit: (prompt: string) => Promise<unknown>; onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Dialog title={`Session start prompt: ${folder.name}`} onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => {
      event.preventDefault();
      if (busy) return;
      setBusy(true); setError('');
      void onSubmit(value.trim()).then(onClose, error => setError(error.message)).finally(() => setBusy(false));
    }}>
      <label><textarea aria-label="Session start prompt" data-dialog-autofocus rows={7} maxLength={folderPromptLimit}
        value={value} onChange={event => setValue(event.target.value)} disabled={busy} /></label>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="primary" disabled={busy || value.trim() === initial}>Save</button></div>
    </form>
  </Dialog>;
}

export function RewriteDialog({ initial, onSubmit, onClose }: { initial: string; onSubmit: (text: string) => Promise<unknown>; onClose: () => void }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Dialog title="Edit your message" onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); setBusy(true); setError(''); void onSubmit(text).then(onClose, e => setError(e.message)).finally(() => setBusy(false)); }}>
      <label>Replacement text<textarea data-dialog-autofocus rows={10} required value={text} disabled={busy} onChange={event => setText(event.target.value)} /></label>
      <p className="dialog-help">This replaces your message and the replies that follow it. Existing images stay attached. Changes to files are not undone.</p>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Save and send'}</button></div>
    </form>
  </Dialog>;
}
