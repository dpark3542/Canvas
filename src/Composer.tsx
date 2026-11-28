import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Model, SessionState } from '../shared.ts';
import type { Annotation } from './annotations.ts';
import { readImages, type Draft } from './drafts.ts';
import { Icon } from './Icon.tsx';
import { matches, shortcuts } from './shortcuts.ts';
export type PiCommand = { name: string; description?: string; source: string };

export function Composer({ draft, update, busy, pending, connected, hasMessages, state, models, levels, commands, onSend, onStop, onCommand, onAnnotation, onError }: {
  draft: Draft; update: (change: (draft: Draft) => Draft) => void; busy: boolean; pending: boolean; connected: boolean; hasMessages: boolean;
  state: SessionState | null; models: Model[]; levels: string[]; commands: PiCommand[];
  onSend: () => void; onStop: () => void; onCommand: (command: { type: 'set_model'; provider: string; modelId: string } | { type: 'set_thinking_level'; level: NonNullable<SessionState>['thinkingLevel'] }) => void;
  onAnnotation: (note: Annotation) => void; onError: (error: unknown) => void;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const [reading, setReading] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    textarea.current!.style.height = 'auto';
    textarea.current!.style.height = `${Math.min(240, Math.max(60, textarea.current!.scrollHeight))}px`;
  }, [draft.text]);
  const previousNotes = useRef(draft.annotations.length);
  useEffect(() => { if (draft.annotations.length > previousNotes.current) textarea.current?.focus(); previousNotes.current = draft.annotations.length; }, [draft.annotations.length]);
  const currentModel = state?.model;
  const choices = currentModel && !models.some(m => m.id === currentModel.id && m.provider === currentModel.provider) ? [currentModel, ...models] : models;
  const imageUnsupported = !!(draft.images.length && currentModel?.input && !currentModel.input.includes('image'));
  const canSend = !!(draft.text.trim() || draft.annotations.length) && !reading && !imageUnsupported && connected;
  async function attach(items: File[]) {
    if (!items.length || reading) return;
    setReading(true);
    try {
      const images = await readImages(items, draft.images);
      // update belongs to this session's draft even if navigation unmounted us.
      update(old => ({ ...old, images: [...old.images, ...images] }));
    } catch (error) { if (mounted.current) onError(error); }
    finally { if (mounted.current) setReading(false); }
  }
  return <>
    {draft.annotations.length > 0 && <div className="annotation-list" aria-label="Pending annotations">{draft.annotations.map((note, index) => <div className="annotation-card" key={note.id}>
      <button type="button" className="annotation-jump" aria-label={`Go to annotation ${index + 1}: ${note.comment}`} onClick={() => onAnnotation(note)} title={`${note.quote}\n\n${note.comment}`}><span className="annotation-card-quote"><Icon name="comment" size={14} />{note.quote}</span><span>{note.comment}</span></button>
      <button type="button" className="annotation-remove" aria-label={`Delete annotation ${index + 1}`} onClick={() => update(old => ({ ...old, annotations: old.annotations.filter(a => a.id !== note.id) }))}><Icon name="close" size={14} /></button>
    </div>)}</div>}
    {draft.images.length > 0 && <div className="attachment-list" aria-label="Image attachments">{draft.images.map(image => <div className="attachment" key={image.id}><img src={`data:${image.mimeType};base64,${image.data}`} alt={image.name} /><button type="button" aria-label={`Remove image ${image.name}`} onClick={() => update(old => ({ ...old, images: old.images.filter(i => i.id !== image.id) }))}><Icon name="close" size={13} /></button></div>)}</div>}
    <form className="composer" onSubmit={event => { event.preventDefault(); if (canSend && !pending) onSend(); }}>
      <textarea ref={textarea} aria-label="Prompt" aria-description={`${busy ? 'Enter to steer the running response.' : 'Enter to send.'} Shift+Enter for a new line. Paste an image to attach it. ${shortcuts.expand.label} expands selection; ${shortcuts.shrink.label} shrinks it.`} placeholder={draft.annotations.length ? 'Add a message, or send just your annotations' : busy ? 'Send a message to steer Pi' : hasMessages ? 'Ask for follow-up changes' : 'Ask Pi anything'} value={draft.text} onChange={event => update(old => ({ ...old, text: event.target.value }))} onPaste={event => {
        const images = [...event.clipboardData.items].filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter((file): file is File => !!file);
        if (!images.length) return;
        event.preventDefault();
        const text = event.clipboardData.getData('text/plain');
        if (text) { const start = event.currentTarget.selectionStart, end = event.currentTarget.selectionEnd; update(old => ({ ...old, text: old.text.slice(0, start) + text + old.text.slice(end) })); }
        void attach(images);
      }} onKeyDown={event => { if (matches(event.nativeEvent, 'send')) { event.preventDefault(); if (!event.repeat && canSend && !pending) onSend(); } }} />
      <div className="composer-toolbar">
        {commands.length > 0 && <select aria-label="Pi commands" className="command-picker" value="" title="Pi extensions, skills and prompt templates" onChange={event => { update(old => ({ ...old, text: `/${event.target.value} ` })); textarea.current?.focus(); }}><option value="">+</option>{[...new Set(commands.map(c => c.source))].map(source => <optgroup label={source} key={source}>{commands.filter(c => c.source === source).map(c => <option key={c.name} value={c.name}>{c.name}{c.description ? ` — ${c.description}` : ''}</option>)}</optgroup>)}</select>}
        <button type="button" className="icon-button attach-button" aria-label="Attach images" title="Attach images, or paste an image" disabled={reading} onClick={() => files.current?.click()}><Icon name="image" size={19} /></button>
        <input ref={files} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={event => { void attach([...event.currentTarget.files ?? []]); event.currentTarget.value = ''; }} />
        {reading && <span className="attachment-status" role="status">Reading images…</span>}
        <div className="model-controls">
          {!!state?.pendingMessageCount && <span className="queue-status" role="status" title="Pi will apply queued messages at its next turn boundary">{state.pendingMessageCount} queued</span>}
          {currentModel ? <span className="select-control"><select aria-label="Model" title="Pi model" disabled={pending || busy || !connected} value={JSON.stringify([currentModel.provider, currentModel.id])} onChange={event => { const [provider, modelId] = JSON.parse(event.target.value); onCommand({ type: 'set_model', provider, modelId }); }}>{[...new Set(choices.map(m => m.provider))].map(provider => <optgroup label={provider} key={provider}>{choices.filter(m => m.provider === provider).map(m => <option key={m.id} value={JSON.stringify([m.provider, m.id])}>{m.name || m.id}</option>)}</optgroup>)}</select><Icon name="chevron" size={12} /></span> : <span className="model-default">Pi defaults</span>}
          {levels.length > 1 && <span className="select-control"><select aria-label="Thinking level" title="Thinking level" disabled={pending || busy || !connected} value={state?.thinkingLevel} onChange={event => onCommand({ type: 'set_thinking_level', level: event.target.value as SessionState['thinkingLevel'] })}>{levels.map(level => <option key={level} value={level}>{level === 'xhigh' ? 'Extra high' : level[0].toUpperCase() + level.slice(1)}</option>)}</select><Icon name="chevron" size={12} /></span>}
        </div>
        {busy && !!(draft.text.trim() || draft.annotations.length) && <button className="send" type="submit" aria-label="Steer response" title="Send to steer Pi at its next turn boundary · Enter" disabled={!canSend || pending}><Icon name="arrow" size={21} /></button>}
        {busy || pending ? <button className="send" type="button" aria-label="Interrupt generation" title={`Stop and clear queued messages · ${shortcuts.interrupt.label}`} onClick={onStop} disabled={!state || !connected}><Icon name="stop" size={19} /></button> : <button className="send" type="submit" aria-label="Send prompt" title={imageUnsupported ? 'This model does not accept images' : `Send · ${shortcuts.send.label}`} disabled={!canSend}><Icon name="arrow" size={21} /></button>}
      </div>
      {imageUnsupported && <p className="attachment-warning" role="alert">This model does not accept images. Choose an image-capable model or remove the attachments.</p>}
    </form>
  </>;
}
