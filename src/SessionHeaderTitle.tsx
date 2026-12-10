import { useLayoutEffect, useRef, useState } from 'react';

export function SessionHeaderTitle({ title, disabled, rename, report }: {
  title: string; disabled: boolean; rename: (name: string) => Promise<unknown>; report: (error: unknown) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const restoreFocus = useRef(false);
  const editing = draft !== undefined;
  useLayoutEffect(() => {
    if (editing) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  function close(focus: boolean) {
    restoreFocus.current = focus;
    setDraft(undefined);
    setFailed(false);
  }
  async function submit() {
    const name = draft?.trim();
    if (!name || inFlight.current || disabled) return;
    if (name === title) { close(true); return; }
    inFlight.current = true;
    setSaving(true);
    setFailed(false);
    try {
      await rename(name);
      close(input.current !== null && document.activeElement === input.current);
    } catch (error) {
      setFailed(true);
      report(error);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  if (!editing) return <button ref={trigger} type="button" className="session-header-title" title={title}
    aria-label={`Rename session: ${title}`} disabled={disabled} onClick={() => setDraft(title)}>{title}</button>;
  return <form className="session-header-edit" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <input ref={input} value={draft} aria-label="Session name" aria-invalid={failed || undefined} readOnly={saving} required
      onChange={event => { setDraft(event.currentTarget.value); }}
      onBlur={() => { if (!inFlight.current && !failed) close(false); }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault(); event.stopPropagation();
        if (!inFlight.current) close(true);
      }} />
  </form>;
}
