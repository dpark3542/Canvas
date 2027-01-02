import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Markdown } from './Conversation.tsx';
import { Icon } from './Icon.tsx';
import { matches, shortcuts } from './shortcuts.ts';
import { isNotePolishFailure, NOTE_LIMIT, normalizePolishedNote, type NotePolishFailure } from '../note-format.ts';

const legacyKey = (sessionId: string) => `canvas.notes.${sessionId}`;
const notesKey = (sessionId: string) => `canvas.notes.list.${sessionId}`;
const draftPrefix = 'canvas.notes.draft.';
const draftKey = (sessionId: string) => draftPrefix + sessionId;
const editPrefix = 'canvas.notes.edit.';
const editKey = (sessionId: string) => editPrefix + sessionId;
type Note = { id: string; text: string; revision?: string; original?: string; polishFailure?: NotePolishFailure };
const polishMessages: Record<NotePolishFailure, string> = {
  'canvas-auth': 'Open the current Canvas launch URL, then retry.',
  'codex-auth': 'Sign in to Codex on the Canvas host, then retry.',
  'timed-out': 'Note polish timed out.',
  'invalid-result': 'The formatter returned an unusable result.',
  'unavailable': 'Note polish is temporarily unavailable.',
};
const sameRevision = (current: Note, note: Note) =>
  current.id === note.id && current.revision === note.revision && current.text === note.text;
type NoteEdit = { id: string; previous: string; text: string };
type NoteState = { notes: Note[]; draft: string };

export function readStoredNotes(sessionId: string): Note[] | undefined {
  try {
    const raw = localStorage.getItem(notesKey(sessionId));
    if (raw) {
      const stored: unknown = JSON.parse(raw);
      if (Array.isArray(stored)) return stored.filter((note): note is Note => note && typeof note.id === 'string' && typeof note.text === 'string'
        && (note.original === undefined || typeof note.original === 'string')).map(note => {
          const { id, original, revision, polishFailure } = note;
          const text = original === undefined ? note.text : normalizePolishedNote(note.text, original) ?? original;
          return { id, text, ...(typeof revision === 'string' ? { revision } : {}),
            ...(original !== undefined && text !== original ? { original } : {}),
            ...(isNotePolishFailure(polishFailure) ? { polishFailure } : {}) };
        });
    }
    const legacy = localStorage.getItem(legacyKey(sessionId));
    return legacy?.trim() ? [{ id: 'legacy', text: legacy }] : [];
  } catch { return undefined; }
}

function readNotes(sessionId: string): NoteState {
  let draft = '';
  try { draft = localStorage.getItem(draftKey(sessionId)) ?? ''; } catch { /* Storage may be disabled. */ }
  return { notes: readStoredNotes(sessionId) ?? [], draft };
}

function readEdit(sessionId: string): NoteEdit | undefined {
  try {
    const edit = JSON.parse(localStorage.getItem(editKey(sessionId)) ?? 'null');
    if (edit && typeof edit.id === 'string' && typeof edit.previous === 'string' && typeof edit.text === 'string') return edit;
  } catch { /* Storage may be disabled. */ }
}

export function hasUnsentNoteDraft(sessionId?: string, excludedSessionIds: readonly string[] = []): boolean {
  try {
    const editing = (id: string) => {
      const edit = readEdit(id);
      return !!edit && edit.previous !== edit.text && !!readStoredNotes(id)?.some(note => note.id === edit.id);
    };
    if (sessionId) return !excludedSessionIds.includes(sessionId) && (Boolean(localStorage.getItem(draftKey(sessionId))?.trim()) || editing(sessionId));
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(draftPrefix) && !excludedSessionIds.includes(key.slice(draftPrefix.length)) && localStorage.getItem(key)?.trim()) return true;
      if (key?.startsWith(editPrefix)) {
        const id = key.slice(editPrefix.length);
        if (!excludedSessionIds.includes(id) && editing(id)) return true;
      }
    }
  } catch { /* Storage may be disabled. */ }
  return false;
}

export function removeNote(sessionId: string) {
  try {
    localStorage.removeItem(notesKey(sessionId));
    localStorage.removeItem(draftKey(sessionId));
    localStorage.removeItem(editKey(sessionId));
    localStorage.removeItem(legacyKey(sessionId));
  } catch { /* Storage may be disabled. */ }
}

function plainEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  return matches(event.nativeEvent, 'send') && event.keyCode !== 229;
}

function NoteEditor({ sessionId, autoPolish }: { sessionId: string; autoPolish: boolean }) {
  const [state, setState] = useState(() => readNotes(sessionId));
  const [edit, setEdit] = useState(() => readEdit(sessionId));
  const [editError, setEditError] = useState('');
  const latest = useRef(state);
  const input = useRef<HTMLTextAreaElement>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, 'working' | 'too-long'>>({});
  const active = useRef(new Map<string, AbortController>());

  useLayoutEffect(() => {
    setStatuses({});
    return () => {
      for (const request of active.current.values()) request.abort();
      active.current.clear();
    };
  }, [autoPolish]);

  useLayoutEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== notesKey(sessionId)) return;
      latest.current = { ...latest.current, notes: readStoredNotes(sessionId) ?? latest.current.notes };
      setState(latest.current);
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [sessionId]);

  function saveDraft(draft: string) {
    latest.current = { ...latest.current, draft };
    setState(latest.current);
    try {
      if (draft) localStorage.setItem(draftKey(sessionId), draft);
      else localStorage.removeItem(draftKey(sessionId));
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  }

  function saveNotes(change: (previous: Note[]) => Note[] | undefined) {
    const notes = change(readStoredNotes(sessionId) ?? latest.current.notes);
    if (!notes) return false;
    try { localStorage.setItem(notesKey(sessionId), JSON.stringify(notes)); }
    catch {
      setSaveFailed(true);
      return false;
    }
    // Never remove the legacy entry before the new list is stored.
    try { localStorage.removeItem(legacyKey(sessionId)); } catch { /* The saved list takes precedence. */ }
    latest.current = { ...latest.current, notes };
    setState(latest.current);
    setSaveFailed(false);
    return true;
  }

  async function polish(note: Note) {
    if (!autoPolish || active.current.has(note.id) ||
        !(readStoredNotes(sessionId) ?? latest.current.notes).some(current => sameRevision(current, note))) return;
    if (note.text.length > NOTE_LIMIT) {
      setStatuses(previous => ({ ...previous, [note.id]: 'too-long' }));
      return;
    }
    const controller = new AbortController();
    active.current.set(note.id, controller);
    setStatuses(previous => ({ ...previous, [note.id]: 'working' }));
    function updateResult(transform: (current: Note) => Note) {
      if (active.current.get(note.id) !== controller) return;
      saveNotes(previous => previous.some(current => sameRevision(current, note))
        ? previous.map(current => sameRevision(current, note) ? transform(current) : current)
        : undefined);
    }
    function failed(polishFailure: NotePolishFailure) {
      updateResult(current => ({ ...current, polishFailure }));
    }
    try {
      const response = await fetch('/api/notes/polish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' },
        signal: controller.signal,
        body: JSON.stringify({ text: note.text }),
      });
      if (response.status === 401) { failed('canvas-auth'); return; }
      const payload = await response.json().catch(() => undefined);
      if (!response.ok) {
        const code = payload?.code;
        failed(isNotePolishFailure(code) && code !== 'canvas-auth' ? code :
          response.status === 504 ? 'timed-out' : 'unavailable');
        return;
      }
      const result = normalizePolishedNote(payload, note.text);
      if (result === undefined) { failed('invalid-result'); return; }
      if (result !== note.text || note.polishFailure) updateResult(current => ({
        id: current.id, revision: crypto.randomUUID(), text: result,
        ...(result !== note.text ? { original: current.text } : current.original !== undefined ? { original: current.original } : {}),
      }));
    } catch {
      failed('unavailable');
    } finally {
      if (active.current.get(note.id) === controller) {
        active.current.delete(note.id);
        setStatuses(previous => {
          const next = { ...previous };
          delete next[note.id];
          return next;
        });
      }
    }
  }

  function stopPolish(id: string) {
    const request = active.current.get(id);
    active.current.delete(id);
    request?.abort();
    setStatuses(previous => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  function changeEdit(next: NoteEdit | undefined) {
    setEdit(next);
    setEditError('');
    try {
      if (next && next.text !== next.previous) localStorage.setItem(editKey(sessionId), JSON.stringify(next));
      else localStorage.removeItem(editKey(sessionId));
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  }

  function finishEdit(card: HTMLElement) {
    changeEdit(undefined);
    requestAnimationFrame(() => card.querySelector<HTMLButtonElement>('.private-notes-edit')?.focus({ preventScroll: true }));
  }

  function saveEdit(card: HTMLElement) {
    if (!edit?.text.trim()) return;
    if (edit.text === edit.previous) { finishEdit(card); return; }
    let found = false;
    const saved = saveNotes(previous => {
      found = previous.some(note => note.id === edit.id && note.text === edit.previous);
      if (found) return previous.map(note => note.id === edit.id ? { id: note.id, revision: crypto.randomUUID(), text: edit.text } : note);
    });
    if (!found) { setEditError('The note changed in another tab.'); return; }
    if (!saved) return;
    stopPolish(edit.id);
    finishEdit(card);
  }

  function deleteNote(id: string) {
    if (!saveNotes(previous => previous.filter(note => note.id !== id))) return;
    if (edit?.id === id) changeEdit(undefined);
    stopPolish(id);
    input.current?.focus({ preventScroll: true });
  }

  function submit() {
    const text = latest.current.draft;
    if (!text.trim()) return;
    const note: Note = { id: crypto.randomUUID(), revision: crypto.randomUUID(), text };
    if (!saveNotes(previous => [...previous, note])) return;
    saveDraft('');
    if (autoPolish) void polish(note);
  }

  return <>
    {state.notes.length > 0 && <ul className="private-notes-list" aria-label="Saved notes">
      {state.notes.map(note => <li key={note.id} data-detail-id={note.id} tabIndex={-1} className={edit?.id === note.id ? 'private-note-editing' : undefined}>
        {edit?.id === note.id ? <form className="private-note-editor" onSubmit={event => {
          event.preventDefault();
          saveEdit(event.currentTarget.parentElement!);
        }}>
          <textarea autoFocus aria-label="Edit note" className="private-notes" rows={3} value={edit.text}
            onChange={event => changeEdit({ ...edit, text: event.currentTarget.value })}
            onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault(); event.stopPropagation();
                finishEdit(event.currentTarget.closest('li')!);
              } else if (plainEnter(event)) {
                event.preventDefault();
                if (!event.repeat) saveEdit(event.currentTarget.closest('li')!);
              }
            }} />
          {editError && <span className="right-pane-status" role="alert">{editError}</span>}
          <div className="private-note-editor-actions">
            <button type="button" onClick={event => finishEdit(event.currentTarget.closest('li')!)}>Cancel</button>
            <button className="send" type="submit" aria-label="Save note" title={`Save note · ${shortcuts.send.label}`} disabled={!edit.text.trim()}><Icon name="arrow" size={21} /></button>
          </div>
        </form> : <>
        <div className="private-note-text"><Markdown text={note.text} diagrams={false} /></div>
        <button className="private-notes-edit" type="button" disabled={!!edit && state.notes.some(other => other.id === edit.id)} aria-label="Edit note" title="Edit note" onClick={() => {
          stopPolish(note.id);
          changeEdit({ id: note.id, previous: note.text, text: note.text });
        }}><Icon name="edit" size={14} /></button>
        <button className="private-notes-delete" type="button" aria-label="Delete note" title="Delete note" onClick={() => deleteNote(note.id)}><Icon name="trash" size={14} /></button>
        {note.original !== undefined && <button className="private-notes-undo" type="button" onClick={() => {
          saveNotes(previous => previous.map(current =>
            current.id === note.id && current.original !== undefined ? { id: current.id, revision: crypto.randomUUID(), text: current.original } : current));
        }}>Undo polish</button>}
        {(statuses[note.id] || (autoPolish && note.polishFailure)) && <p className="right-pane-status" role="status">
          {statuses[note.id] === 'working' ? 'Polishing…' : statuses[note.id] === 'too-long'
            ? 'Note too long to polish.' : polishMessages[note.polishFailure!]}
        </p>}
        {autoPolish && note.polishFailure && !statuses[note.id] && <button className="private-notes-undo" type="button" onClick={() => void polish(note)}>Retry polish</button>}
        </>}
      </li>)}
    </ul>}
    <form className="private-notes-form" onSubmit={event => { event.preventDefault(); submit(); }}>
      <textarea ref={input} aria-label="Private notes" className="private-notes" rows={3} value={state.draft}
        onChange={event => saveDraft(event.currentTarget.value)} onKeyDown={event => {
          if (!plainEnter(event)) return;
          event.preventDefault();
          if (!event.repeat) submit();
        }} />
      <button className="send" type="submit" aria-label="Add note" title={`Add note · ${shortcuts.send.label}`} disabled={!state.draft.trim()}><Icon name="arrow" size={21} /></button>
    </form>
    {saveFailed && <p className="right-pane-status" role="alert">Couldn’t save notes.</p>}
  </>;
}

export function Notes({ sessionId, autoPolish }: { sessionId?: string; autoPolish: boolean }) {
  return <details className="right-pane-section" data-detail-kind="note" open>
    <summary><Icon name="file" size={16} /><span>Notes</span><Icon name="chevron" size={12} /></summary>
    {sessionId && <div className="right-pane-body">
      <NoteEditor key={sessionId} sessionId={sessionId} autoPolish={autoPolish} />
    </div>}
  </details>;
}
