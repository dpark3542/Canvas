import { useLayoutEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Folder } from '../shared.ts';
import { folderAncestors, folderLabel, orderedFolders } from '../folders.ts';
import { Icon } from './Icon.tsx';

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // React autoFocus would run before the native dialog becomes focusable.
    dialog.querySelector<HTMLElement>('[data-dialog-autofocus]')?.focus({ preventScroll: true });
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
      <label>{label}<input data-dialog-autofocus required value={value} onChange={event => setValue(event.target.value)} disabled={busy} /></label>
      {title === 'New chat' && <p className="dialog-help">Codex uses this folder for tools, configuration and project instructions. Existing Codex approval and sandbox settings apply.</p>}
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="primary" disabled={busy || !value.trim()}>{busy ? 'Please wait…' : submitLabel}</button></div>
    </form>
  </Dialog>;
}

export function FolderDialog({ groups, folder, onSubmit, onClose }: {
  groups: Folder[]; folder?: Folder; onSubmit: (name: string, parentId?: string) => Promise<unknown>; onClose: () => void;
}) {
  const [name, setName] = useState(folder?.name ?? '');
  const [parent, setParent] = useState(folder?.parentId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const parents = folder ? orderedFolders(groups).filter(f => f.id !== folder.id && !folderAncestors(groups, f.id).includes(folder.id)) : [];
  return <Dialog title={folder ? 'Rename folder' : 'New folder'} onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); setBusy(true); setError(''); void onSubmit(name.trim(), parent || undefined).then(onClose, e => setError(e.message)).finally(() => setBusy(false)); }}>
      <label>Folder name<input data-dialog-autofocus required maxLength={200} value={name} onChange={event => setName(event.target.value)} disabled={busy} /></label>
      {folder && <label className="dialog-field">Parent folder<select value={parent} onChange={event => setParent(event.target.value)} disabled={busy}><option value="">Top level</option>{parents.map(f => <option key={f.id} value={f.id}>{folderLabel(groups, f.id)}</option>)}</select></label>}
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="primary" disabled={busy || !name.trim()}>{busy ? 'Please wait…' : 'Save'}</button></div>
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
      <p className="dialog-help">This forks from your message and generates a new response. Existing images are retained. The original conversation stays available; tool/file changes are not undone.</p>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !text.trim()}>{busy ? 'Creating branch…' : 'Fork and send'}</button></div>
    </form>
  </Dialog>;
}
