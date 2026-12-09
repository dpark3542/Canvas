import { useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';

const legacyKey = (sessionId: string) => `canvas.notes.${sessionId}`;
const notesKey = (sessionId: string) => `canvas.notes.list.${sessionId}`;
const draftPrefix = 'canvas.notes.draft.';
const draftKey = (sessionId: string) => draftPrefix + sessionId;
const polishLimit = 16_000;
type Note = { id: string; text: string; original?: string };
type NoteState = { notes: Note[]; draft: string };

function readStoredNotes(sessionId: string): Note[] | undefined {
  try {
    const raw = localStorage.getItem(notesKey(sessionId));
    if (raw) {
      const stored: unknown = JSON.parse(raw);
      if (Array.isArray(stored)) return stored.filter(note => note && typeof note.id === 'string' && typeof note.text === 'string'
        && (note.original === undefined || typeof note.original === 'string'));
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

export function hasUnsentNoteDraft(sessionId?: string, excludedSessionIds: readonly string[] = []): boolean {
  try {
    if (sessionId) return !excludedSessionIds.includes(sessionId) && Boolean(localStorage.getItem(draftKey(sessionId))?.trim());
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(draftPrefix) && !excludedSessionIds.includes(key.slice(draftPrefix.length)) && localStorage.getItem(key)?.trim()) return true;
    }
  } catch { /* Storage may be disabled. */ }
  return false;
}

export function removeNote(sessionId: string) {
  try {
    localStorage.removeItem(notesKey(sessionId));
    localStorage.removeItem(draftKey(sessionId));
    localStorage.removeItem(legacyKey(sessionId));
  } catch { /* Storage may be disabled. */ }
}

function NoteEditor({ sessionId, autoPolish }: { sessionId: string; autoPolish: boolean }) {
  const [state, setState] = useState(() => readNotes(sessionId));
  const latest = useRef(state);
  const [saveFailed, setSaveFailed] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, 'working' | 'failed' | 'too-long'>>({});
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

  function saveNotes(change: (previous: Note[]) => Note[]) {
    const notes = change(readStoredNotes(sessionId) ?? latest.current.notes);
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
    if (note.text.length > polishLimit) {
      setStatuses(previous => ({ ...previous, [note.id]: 'too-long' }));
      return;
    }
    const controller = new AbortController();
    active.current.set(note.id, controller);
    setStatuses(previous => ({ ...previous, [note.id]: 'working' }));
    try {
      const response = await fetch('/api/notes/polish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' },
        signal: controller.signal,
        body: JSON.stringify({ text: note.text }),
      });
      if (!response.ok) throw new Error('Formatting failed.');
      const result: unknown = (await response.json()).text;
      if (typeof result !== 'string' || !result.trim() || result.length > polishLimit) throw new Error('Invalid formatting result.');
      if (active.current.get(note.id) !== controller) return;
      if (result !== note.text) saveNotes(previous => previous.map(current =>
        current.id === note.id && current.text === note.text ? { ...current, text: result, original: current.text } : current));
      setStatuses(previous => {
        const next = { ...previous };
        delete next[note.id];
        return next;
      });
    } catch {
      if (active.current.get(note.id) === controller) setStatuses(previous => ({ ...previous, [note.id]: 'failed' }));
    } finally {
      if (active.current.get(note.id) === controller) active.current.delete(note.id);
    }
  }

  function submit() {
    const text = latest.current.draft;
    if (!text.trim()) return;
    const note: Note = { id: crypto.randomUUID(), text };
    if (!saveNotes(previous => [...previous, note])) return;
    saveDraft('');
    if (autoPolish) void polish(note);
  }

  return <>
    {state.notes.length > 0 && <ul className="private-notes-list" aria-label="Saved notes">
      {state.notes.map(note => <li key={note.id}>
        <p className="private-note-text">{note.text}</p>
        {note.original !== undefined && <button className="private-notes-undo" type="button" onClick={() => {
          saveNotes(previous => previous.map(current =>
            current.id === note.id && current.original !== undefined ? { id: current.id, text: current.original } : current));
        }}>Undo polish</button>}
        {statuses[note.id] && <p className="right-pane-status" role="status">
          {statuses[note.id] === 'working' ? 'Polishing…' : statuses[note.id] === 'failed'
            ? 'Couldn’t polish your note.' : 'Note too long to polish.'}
        </p>}
      </li>)}
    </ul>}
    <form className="private-notes-form" onSubmit={event => { event.preventDefault(); submit(); }}>
      <textarea aria-label="Private notes" className="private-notes" rows={3} value={state.draft}
        onChange={event => saveDraft(event.currentTarget.value)} onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
            || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          submit();
        }} />
      <button className="private-notes-add" type="submit" disabled={!state.draft.trim()}>Add note</button>
    </form>
    {saveFailed && <p className="right-pane-status" role="alert">Couldn’t save notes.</p>}
  </>;
}

export function Notes({ sessionId, autoPolish }: { sessionId?: string; autoPolish: boolean }) {
  return <details className="right-pane-section" open>
    <summary><Icon name="file" size={16} /><span>Notes</span><Icon name="chevron" size={12} /></summary>
    {sessionId && <div className="right-pane-body">
      <NoteEditor key={sessionId} sessionId={sessionId} autoPolish={autoPolish} />
    </div>}
  </details>;
}
