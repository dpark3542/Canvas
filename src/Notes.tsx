import { useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';

const noteKey = (sessionId: string) => `canvas.notes.${sessionId}`;
const polishDelay = 900;
const polishLimit = 16_000;

export function removeNote(sessionId: string) {
  try {
    localStorage.removeItem(noteKey(sessionId));
  } catch { /* Storage may be disabled. */ }
}

function readLocal(key: string) {
  try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
}

function NoteEditor({ sessionId, autoPolish }: { sessionId: string; autoPolish: boolean }) {
  const [text, setText] = useState(() => readLocal(noteKey(sessionId)));
  const [saveFailed, setSaveFailed] = useState(false);
  const [status, setStatus] = useState<'idle' | 'working' | 'failed' | 'too-long'>('idle');
  const [beforePolish, setBeforePolish] = useState<string>();
  const pending = useRef<{ timer?: ReturnType<typeof setTimeout>; controller: AbortController }>(undefined);
  const composing = useRef(false);

  function cancelPolish() {
    clearTimeout(pending.current?.timer);
    pending.current?.controller.abort();
    pending.current = undefined;
  }
  useLayoutEffect(() => {
    if (!autoPolish) setStatus('idle');
    return cancelPolish;
  }, [autoPolish]);

  function save(next: string) {
    setText(next);
    try {
      if (next) localStorage.setItem(noteKey(sessionId), next);
      else localStorage.removeItem(noteKey(sessionId));
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  }

  function queuePolish(input: string) {
    cancelPolish();
    setStatus('idle');
    if (!autoPolish || !input.trim() || composing.current) return;
    if (input.length > polishLimit) {
      setStatus('too-long');
      return;
    }
    const controller = new AbortController();
    const request = { controller, timer: setTimeout(async () => {
      setStatus('working');
      try {
        const response = await fetch('/api/notes/polish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' },
          signal: controller.signal,
          body: JSON.stringify({ text: input }),
        });
        if (!response.ok) throw new Error('Formatting failed.');
        const result: unknown = (await response.json()).text;
        if (typeof result !== 'string' || !result.trim() || result.length > polishLimit) throw new Error('Invalid formatting result.');
        if (pending.current !== request) return;
        pending.current = undefined;
        setStatus('idle');
        if (result !== input) {
          setBeforePolish(input);
          save(result);
        }
      } catch {
        if (pending.current !== request) return;
        pending.current = undefined;
        setStatus('failed');
      }
    }, polishDelay) };
    pending.current = request;
  }

  return <>
    <textarea aria-label="Private notes" aria-describedby="private-notes-description" className="private-notes"
      rows={4} value={text} placeholder="Write a note…"
      onCompositionStart={() => { composing.current = true; cancelPolish(); setStatus('idle'); }}
      onCompositionEnd={event => { composing.current = false; queuePolish(event.currentTarget.value); }}
      onChange={event => {
        const next = event.currentTarget.value;
        save(next);
        setBeforePolish(undefined);
        queuePolish(next);
      }} />
    {beforePolish !== undefined && <div className="private-notes-controls">
      <button className="private-notes-undo" type="button" onClick={() => {
        cancelPolish();
        save(beforePolish);
        setBeforePolish(undefined);
        setStatus('idle');
      }}>Undo polish</button>
    </div>}
    <p className="right-pane-empty" id="private-notes-description">
      {autoPolish ? 'Saved in this browser. Auto-polish sends edits to a separate model, never to your chat.' : 'Saved in this browser. Not sent to Codex.'}
    </p>
    <p className={!autoPolish || status === 'idle' ? 'sr-only' : 'right-pane-empty'} role="status">
      {!autoPolish ? '' : status === 'working' ? 'Polishing…' : status === 'failed' ? 'Couldn’t polish your note. Your original text is unchanged.' : status === 'too-long' ? 'This note is too long to auto-polish.' : ''}
    </p>
    {saveFailed && <p className="right-pane-empty" role="alert">Couldn’t save notes in this browser. Copy your text before closing.</p>}
  </>;
}

export function Notes({ sessionId, autoPolish }: { sessionId?: string; autoPolish: boolean }) {
  return <details className="right-pane-section" open>
    <summary><Icon name="file" size={16} /><span>Notes</span><Icon name="chevron" size={12} /></summary>
    <div className="right-pane-body">
      {sessionId ? <NoteEditor key={sessionId} sessionId={sessionId} autoPolish={autoPolish} /> : <p className="right-pane-empty">Open or create a chat to take notes.</p>}
    </div>
  </details>;
}
