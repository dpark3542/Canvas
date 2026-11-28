import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ExtensionDialog, Folder } from '../shared.ts';
import { folderAncestors, folderLabel, orderedFolders } from '../folders.ts';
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

export function FolderDialog({ groups, folder, parentId, onSubmit, onClose }: {
  groups: Folder[]; folder?: Folder; parentId?: string; onSubmit: (name: string, parentId?: string) => Promise<unknown>; onClose: () => void;
}) {
  const [name, setName] = useState(folder?.name ?? '');
  const [parent, setParent] = useState(folder?.parentId ?? parentId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const parents = orderedFolders(groups).filter(f => !folder || (f.id !== folder.id && !folderAncestors(groups, f.id).includes(folder.id)));
  return <Dialog title={folder ? 'Rename folder' : 'New folder'} onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); setBusy(true); setError(''); void onSubmit(name.trim(), parent || undefined).then(onClose, e => setError(e.message)).finally(() => setBusy(false)); }}>
      <label>Folder name<input autoFocus required maxLength={200} value={name} onChange={event => setName(event.target.value)} disabled={busy} /></label>
      <label className="dialog-field">Parent folder<select value={parent} onChange={event => setParent(event.target.value)} disabled={busy}><option value="">Top level</option>{parents.map(f => <option key={f.id} value={f.id}>{folderLabel(groups, f.id)}</option>)}</select></label>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="primary" disabled={busy || !name.trim()}>{busy ? 'Please wait…' : 'Save'}</button></div>
    </form>
  </Dialog>;
}

export function RewriteDialog({ initial, userMessage, onSubmit, onClose }: { initial: string; userMessage: boolean; onSubmit: (text: string) => Promise<unknown>; onClose: () => void }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Dialog title="Rewrite message" onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); setBusy(true); setError(''); void onSubmit(text).then(onClose, e => setError(e.message)).finally(() => setBusy(false)); }}>
      <label>Replacement text<textarea autoFocus rows={10} required value={text} disabled={busy} onChange={event => setText(event.target.value)} /></label>
      <p className="dialog-help">{userMessage ? 'Fork from this prompt and generate a new response. Existing images are retained.' : 'Create a native branch ending with your edited replacement. It is marked as edited by you, not a new model response.'} The original conversation stays available. Later messages stay on the original branch. Tool/file changes are not undone or re-run.</p>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !text.trim()}>{busy ? 'Creating branch…' : userMessage ? 'Fork and send' : 'Save edited branch'}</button></div>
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
