import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Model, SessionReview, SessionState, ThinkingLevel } from '../shared.ts';
import type { Annotation } from './annotations.ts';
import { readImages, type Draft } from './drafts.ts';
import { capabilityEdit, capabilityEnd, capabilityTokenEnd, capabilityMentions, capabilitySelections, capabilityToken, matchCapabilityMentions, moveCapabilities, reservedCapabilityName, type Capability, type CapabilitySelection, type CapabilityTag } from '../capabilities.ts';
import { DraftSkillChips } from './DraftSkillChips.tsx';
import './capability.css';
import { AnnotationMath } from './AnnotationMath.tsx';
import { Icon } from './Icon.tsx';
import { matches, shortcuts } from './shortcuts.ts';

const goalOption = { id: 'goal', kind: 'command', name: 'goal', label: 'Goal', description: '' } as const;

export function Composer({ draft, update, busy, pending, connected, hasMessages, state, model, thinkingLevel, models, levels, onSend, onStop, onCommand, onAnnotation, onError, restoring, onAttachmentReading, loadCapabilities, statusRows, reviewModel, onReviewModel }: {
  draft: Draft; update: (change: (draft: Draft) => Draft) => void; busy: boolean; pending: boolean; connected: boolean; hasMessages: boolean;
  state: SessionState | null; model?: Model; thinkingLevel?: ThinkingLevel; models: Model[]; levels: string[];
  onSend: () => void; onStop: () => void; onCommand: (command: { type: 'set_model'; provider: string; modelId: string } | { type: 'set_thinking_level'; level: NonNullable<SessionState>['thinkingLevel'] }) => void;
  onAnnotation: (note: Annotation) => void; onError: (error: unknown) => void;
  statusRows?: ReactNode;
  reviewModel?: SessionReview['model'];
  onReviewModel?: (model: NonNullable<SessionReview['model']> | null) => void;
  loadCapabilities: () => Promise<Capability[]>; restoring: boolean; onAttachmentReading: (reading: boolean) => void;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const [reading, setReading] = useState(false);
  const menuId = useId();
  const [typedQuery, setQuery] = useState<{ start: number; end: number; name: string }>();
  const [catalog, setCatalog] = useState<Capability[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [selected, setSelected] = useState(0);
  const requested = useRef(false);
  const caret = useRef<number | undefined>(undefined);
  // A native textarea gives the same offset to both sides of the right
  // edge. Remember which side an arrow or mouse action chose.
  const outsideSkill = useRef<number | undefined>(undefined);
  const enteredSkill = useRef<number | undefined>(undefined);
  const arrowFrom = useRef<number | undefined>(undefined);
  const mentions = useMemo(() => capabilityMentions(draft.text), [draft.text]);
  const draftTags = useMemo(() => {
    const picked = capabilitySelections<CapabilityTag>(draft.capabilities, draft.text);
    if (!catalog) return picked;
    return [...picked, ...matchCapabilityMentions(mentions, catalog, picked)];
  }, [catalog, draft.capabilities, draft.text, mentions]);
  const query = typedQuery && !draftTags.some(tag => typedQuery.start >= tag.start && typedQuery.start < capabilityEnd(tag)) ? typedQuery : undefined;
  const candidates = query && !draft.text.slice(0, query.start).trim() ? [goalOption, ...catalog ?? []] : catalog ?? [];
  const options = query ? candidates.filter(item => {
    const name = query.name.toLowerCase();
    return (item.kind === 'command' || !reservedCapabilityName(item.name)) &&
      (item.name.toLowerCase().includes(name) || item.label.toLowerCase().includes(name));
  }).sort((a, b) => Number(b.name.toLowerCase() === query.name.toLowerCase()) - Number(a.name.toLowerCase() === query.name.toLowerCase())).slice(0, 8) : [];
  const highlighted = Math.min(selected, Math.max(0, options.length - 1));
  function syncQuery(input: HTMLTextAreaElement, selections = draft.capabilities) {
    const { selectionStart: end, selectionEnd, value } = input;
    const match = connected && !restoring && end === selectionEnd &&
      capabilityMentions(value, true).find(item => item.start + item.name.length + 1 === end);
    if (!match || selections?.some(item => match.start >= item.start && match.start < capabilityEnd(item))) {
      setQuery(undefined); return;
    }
    const { start, name } = match;
    setQuery(previous => {
      if (previous?.start === start && previous.end === end && previous.name === name) return previous;
      return { start, end, name };
    });
  }
  useEffect(() => {
    if (requested.current || !connected || restoring || (!query && !mentions.length)) return;
    requested.current = true;
    setLoadFailed(false);
    void loadCapabilities().then(setCatalog, () => setLoadFailed(true));
  }, [connected, restoring, query, mentions, loadCapabilities]);
  useEffect(() => { setSelected(0); }, [query]);
  useEffect(() => {
    document.getElementById(`${menuId}-${highlighted}`)?.scrollIntoView({ block: 'nearest' });
  }, [highlighted, options.length, menuId]);
  function rightEdge(position: number, tags: CapabilitySelection[] = draftTags) {
    return tags.find(tag => tag.kind === 'skill' && capabilityEnd(tag) === position);
  }
  function edit(value: string, browserCaret?: number) {
    if (value === draft.text) return draft.capabilities;
    let change = capabilityEdit(draft.text, value, browserCaret);
    const active = rightEdge(change.start);
    const outside = active && outsideSkill.current === active.start;
    if (outside && change.start === change.end && /^\S/u.test(value.slice(change.start, change.afterEnd)) &&
        /[\p{L}\p{N}_/-]/u.test(value[change.start] ?? '') && /\S/u.test(draft.text[change.start - 1] ?? '')) {
      // Keep the two logical text runs distinct even though the native caret
      // on either side of the box shares a character offset.
      value = value.slice(0, change.start) + ' ' + value.slice(change.start);
      change = { ...change, afterEnd: change.afterEnd + 1 };
      caret.current = change.afterEnd;
    }
    if (active && enteredSkill.current === active.start && !outside && change.start === change.end &&
      change.start === capabilityTokenEnd(active) && /^\S/u.test(value.slice(change.start, change.afterEnd))) {
      // Re-entering an empty box should start an argument, not rename /skill.
      value = value.slice(0, change.start) + ' ' + value.slice(change.start);
      change = { ...change, afterEnd: change.afterEnd + 1 };
      caret.current = change.afterEnd;
    }
    const existing = capabilitySelections<CapabilityTag>(draft.capabilities, draft.text);
    const inferred = active && !outside && !existing.some(item => item.start === active.start) ? active : undefined;
    const capabilities = moveCapabilities(inferred ? [...existing, inferred] : existing, draft.text, value, outside ? undefined : active?.start, change)
      .filter(item => item.start !== inferred?.start || item.argumentEnd !== undefined);
    outsideSkill.current = enteredSkill.current = undefined;
    update(old => ({ ...old, text: value, capabilities }));
    return capabilities;
  }
  function pick(item: Capability | typeof goalOption) {
    if (!query || !textarea.current) return;
    const { start, end } = query;
    const token = capabilityToken(item.name), insertion = token + (draft.text[end] === ' ' ? '' : ' ');
    const text = draft.text.slice(0, start) + insertion + draft.text.slice(end);
    caret.current = start + token.length + 1;
    setQuery(undefined);
    outsideSkill.current = enteredSkill.current = undefined;
    update(old => {
      const capabilities = moveCapabilities(old.capabilities, old.text, text);
      return { ...old, text, capabilities: item.kind === 'command' ? capabilities : [...capabilities, { start, id: item.id, name: item.name, kind: item.kind, label: item.label, ...(item.kind === 'skill' ? { argumentEnd: start + token.length + 1 } : {}) }] };
    });
    textarea.current.focus();
  }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useLayoutEffect(() => {
    textarea.current!.style.height = 'auto';
    textarea.current!.style.height = `${Math.min(240, Math.max(60, textarea.current!.scrollHeight))}px`;
    if (caret.current !== undefined) { textarea.current!.setSelectionRange(caret.current, caret.current); caret.current = undefined; }
  }, [draft.text, draft.capabilities]);
  const previousNotes = useRef(draft.annotations.length);
  useEffect(() => { if (draft.annotations.length > previousNotes.current) textarea.current?.focus(); previousNotes.current = draft.annotations.length; }, [draft.annotations.length]);
  const currentModel = model;
  const choices = currentModel && !models.some(m => m.id === currentModel.id && m.provider === currentModel.provider) ? [currentModel, ...models] : models;
  const sendModel = busy && state?.nextModelSelected ? state.activeModel : currentModel;
  const imageUnsupported = !!(draft.images.length && sendModel?.input && !sendModel.input.includes('image'));
  const hasContent = !!(draft.text.trim() || draft.annotations.length || draft.images.length);
  const canSend = hasContent && !reading && !restoring && !imageUnsupported && connected;
  async function attach(items: File[]) {
    if (!items.length || reading || restoring) return;
    setReading(true); onAttachmentReading(true);
    try {
      const images = await readImages(items, draft.images);
      // update belongs to this session's draft even if navigation unmounted us.
      update(old => ({ ...old, images: [...old.images, ...images] }));
    } catch (error) { if (mounted.current) onError(error); }
    finally { onAttachmentReading(false); if (mounted.current) setReading(false); }
  }
  return <>
    {draft.annotations.length > 0 && <div className="annotation-list" aria-label="Pending annotations">{draft.annotations.map((note, index) => <div className="annotation-card" key={note.id}>
      <button type="button" className="annotation-jump" aria-label={`Go to annotation ${index + 1}: ${note.comment}`} onClick={() => onAnnotation(note)} title={`${note.quote}\n\n${note.comment}`}><span className="annotation-card-quote"><Icon name="comment" size={14} /><span><AnnotationMath text={note.quote} /></span></span><span><AnnotationMath text={note.comment} /></span></button>
      <button type="button" className="annotation-remove" aria-label={`Delete annotation ${index + 1}`} onClick={() => update(old => ({ ...old, annotations: old.annotations.filter(a => a.id !== note.id) }))}><Icon name="close" size={14} /></button>
    </div>)}</div>}
    {draft.images.length > 0 && <div className="attachment-list" aria-label="Image attachments">{draft.images.map(image => <div className="attachment" key={image.id}><img src={`data:${image.mimeType};base64,${image.data}`} alt={image.name} /><button type="button" aria-label={`Remove image ${image.name}`} onClick={() => update(old => ({ ...old, images: old.images.filter(i => i.id !== image.id) }))}><Icon name="close" size={13} /></button></div>)}</div>}
    {statusRows && <div className="composer-status">{statusRows}</div>}
    <form className="composer" onSubmit={event => { event.preventDefault(); if (canSend && !pending) onSend(); }}>
      <div className={`composer-draft${draftTags.length ? ' has-skill-chips' : ''}`}>
      <textarea ref={textarea} readOnly={restoring} aria-label="Prompt" aria-autocomplete="list" aria-controls={query ? menuId : undefined} aria-activedescendant={query && options.length ? `${menuId}-${highlighted}` : undefined} aria-description={`${busy ? 'Enter to steer the running response.' : 'Enter to send.'} Shift+Enter for a new line. Paste an image to attach it. ${shortcuts.expand.label} expands selection; ${shortcuts.shrink.label} shrinks it.`} placeholder={draft.annotations.length ? 'Add a message, or send just your annotations' : busy ? 'Send a message to steer Codex' : hasMessages ? 'Ask for follow-up changes' : 'Ask Codex anything'} value={draft.text} onChange={event => { const field = event.currentTarget; syncQuery(field, edit(field.value, field.selectionEnd)); }} onClick={event => {
        const field = event.currentTarget;
        const position = field.selectionStart;
        const skill = field.selectionEnd === position && draftTags.find(tag => tag.kind === 'skill' && position >= tag.start && position <= capabilityEnd(tag));
        const inside = skill && Array.from(field.parentElement!.querySelectorAll<HTMLElement>(`[data-skill-start="${skill.start}"]`)).some(span =>
          Array.from(span.getClientRects()).some(rect => event.clientX >= rect.left && event.clientX < rect.right && event.clientY >= rect.top && event.clientY < rect.bottom));
        outsideSkill.current = skill && !inside && position === capabilityEnd(skill) ? skill.start : undefined;
        enteredSkill.current = skill && inside ? skill.start : undefined;
        if (skill && inside && position < capabilityTokenEnd(skill)) {
          const argumentStart = capabilityTokenEnd(skill);
          const target = /\s/u.test(draft.text[argumentStart] ?? '') && argumentStart < capabilityEnd(skill) ? argumentStart + 1 : argumentStart;
          field.setSelectionRange(target, target);
        }
        syncQuery(field);
      }} onBlur={() => setQuery(undefined)} onPaste={event => {
        if (restoring) return;
        const images = [...event.clipboardData.items].filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter((file): file is File => !!file);
        if (!images.length) return;
        event.preventDefault();
        const text = event.clipboardData.getData('text/plain');
        if (text) { const start = event.currentTarget.selectionStart, end = event.currentTarget.selectionEnd; edit(draft.text.slice(0, start) + text + draft.text.slice(end), start + text.length); }
        void attach(images);
      }} onKeyDown={event => {
        const field = event.currentTarget;
        if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey &&
          !event.nativeEvent.isComposing && field.selectionStart === field.selectionEnd) {
          arrowFrom.current = field.selectionStart;
          const edge = rightEdge(field.selectionStart);
          if (edge && event.key === 'ArrowRight' && outsideSkill.current !== edge.start) {
            event.preventDefault(); outsideSkill.current = edge.start; enteredSkill.current = undefined; setQuery(undefined); return;
          }
          if (edge && event.key === 'ArrowLeft' && outsideSkill.current === edge.start) {
            event.preventDefault(); outsideSkill.current = undefined; enteredSkill.current = edge.start; return;
          }
        }
        if (query && !event.nativeEvent.isComposing) {
          if (event.key === 'Escape') { event.preventDefault(); setQuery(undefined); return; }
          if (options.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
            event.preventDefault(); setSelected((highlighted + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length); return;
          }
          if (options.length && (matches(event.nativeEvent, 'send') || (event.key === 'Tab' && !event.shiftKey))) {
            event.preventDefault(); if (!event.repeat) pick(options[highlighted]); return;
          }
        }
        if (matches(event.nativeEvent, 'send')) { event.preventDefault(); if (!event.repeat && canSend && !pending) onSend(); }
      }} onKeyUp={event => {
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
          const edge = rightEdge(event.currentTarget.selectionStart);
          if (event.key === 'End') { outsideSkill.current = edge?.start; enteredSkill.current = undefined; }
          else if (edge && event.key === 'ArrowLeft' && arrowFrom.current !== undefined && arrowFrom.current > event.currentTarget.selectionStart) {
            outsideSkill.current = undefined; enteredSkill.current = edge.start;
          } else if (!edge || edge.start !== outsideSkill.current) outsideSkill.current = undefined;
          arrowFrom.current = undefined;
          syncQuery(event.currentTarget);
        }
      }} />
      {draftTags.length > 0 && <DraftSkillChips input={textarea} text={draft.text} tags={draftTags} />}
      </div>
      {query && <div className="capability-picker">
        {!options.length && <div className="capability-status" role="status">{loadFailed ? 'Could not load skills or plugins' : !catalog ? 'Loading skills and plugins…' : 'No matching skills or plugins'}</div>}
        <div id={menuId} role="listbox" aria-label="Skills and plugins">{options.map((item, index) =>
          <div key={item.kind + ':' + item.id} id={`${menuId}-${index}`} role="option" aria-selected={highlighted === index}
            onPointerMove={() => setSelected(index)} onPointerDown={event => event.preventDefault()} onClick={() => pick(item)}>
            <Icon name="sparkles" size={15} /><span><strong>{item.label}</strong>{item.label !== item.name && <small>{capabilityToken(item.name)}</small>}</span>
            <span className="capability-kind">{item.kind}</span>
          </div>)}</div>
      </div>}
      <div className="composer-toolbar">
        <button type="button" className="icon-button attach-button" aria-label="Attach images" title="Add photos" disabled={reading || restoring} onClick={() => files.current?.click()}><Icon name="plus" size={22} /></button>
        <input ref={files} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={event => { void attach([...event.currentTarget.files ?? []]); event.currentTarget.value = ''; }} />
        {reading && <span className="attachment-status" role="status">Reading images…</span>}
        <div className="model-controls">
          {!!state?.pendingMessageCount && <span className="queue-status" role="status" title="Codex will apply follow-up messages after the current turn">{state.pendingMessageCount} follow-up{state.pendingMessageCount === 1 ? '' : 's'}</span>}
          {currentModel ? <span className="select-control"><select aria-label="Model" title={busy ? "Model for the next new turn" : "Codex model"} disabled={pending || !connected} value={JSON.stringify([currentModel.provider, currentModel.id])} onChange={event => { const [provider, modelId] = JSON.parse(event.target.value); onCommand({ type: 'set_model', provider, modelId }); }}>{[...new Set(choices.map(m => m.provider))].map(provider => <optgroup label={provider} key={provider}>{choices.filter(m => m.provider === provider).map(m => <option key={m.id} value={JSON.stringify([m.provider, m.id])}>{m.name || m.id}</option>)}</optgroup>)}</select><Icon name="chevron" size={12} /></span> : null}
          {onReviewModel && <span className={`select-control review-select${reviewModel ? ' review-selected' : ''}`}><select aria-label="Review model"
            disabled={pending || !connected} value={reviewModel ? JSON.stringify([reviewModel.provider, reviewModel.id]) : ''}
            onChange={event => {
              const value = event.target.value;
              if (!value) onReviewModel(null);
              else { const [provider, id] = JSON.parse(value); onReviewModel({ provider, id }); }
            }}>
            <option value="">{reviewModel ? 'Off' : 'Review: Off'}</option>
            {choices.filter(model => !model.input || model.input.includes('text')).map(model => {
              const selected = model.id === reviewModel?.id && model.provider === reviewModel?.provider;
              const value = JSON.stringify([model.provider, model.id]);
              return <option key={value} value={value}>{selected ? 'Review: ' : ''}{model.name || model.id}</option>;
            })}
            {reviewModel && !choices.some(model => model.id === reviewModel.id && model.provider === reviewModel.provider && (!model.input || model.input.includes('text'))) &&
              <option value={JSON.stringify([reviewModel.provider, reviewModel.id])}>Review: {reviewModel.id}</option>}
          </select><Icon name="chevron" size={12} /></span>}
          {levels.length > 1 && <span className="select-control"><select aria-label="Thinking level" title={busy ? "Thinking level for the next new turn" : "Thinking level"} disabled={pending || !connected} value={thinkingLevel} onChange={event => onCommand({ type: 'set_thinking_level', level: event.target.value as SessionState['thinkingLevel'] })}>{levels.map(level => <option key={level} value={level}>{level === 'xhigh' ? 'Extra high' : level[0].toUpperCase() + level.slice(1)}</option>)}</select><Icon name="chevron" size={12} /></span>}
        </div>
        {busy && hasContent && <button className="send" type="submit" aria-label="Steer response" title="Send to steer Codex · Enter" disabled={!canSend || pending}><Icon name="arrow" size={21} /></button>}
        {busy || pending ? <button className="send" type="button" aria-label="Interrupt generation" title="Stop and clear pending follow-ups" onClick={onStop} disabled={!state || !connected}><Icon name="stop" size={19} /></button> : <button className="send" type="submit" aria-label="Send prompt" title={imageUnsupported ? 'This model does not accept images' : `Send · ${shortcuts.send.label}`} disabled={!canSend || pending}><Icon name="arrow" size={21} /></button>}
      </div>
      {imageUnsupported && <p className="attachment-warning" role="alert">This model does not accept images. Choose an image-capable model or remove the attachments.</p>}
    </form>
  </>;
}
