import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { normalizeSearchText, searchQueryLimit, type SearchMessage, type SearchResult } from '../search.ts';
import type { Metadata, SessionItem } from '../shared.ts';
import { searchDetails } from './search-details.ts';
import { importSearchFiles, loadSearchFiles, saveSearchFiles, searchCustom, searchFilesKey, type CustomSearchResult } from './search-files.ts';
import { Markdown } from './Conversation.tsx';
import { Dialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import './search-all.css';

export function listenForDoubleShift(open: () => void) {
  let down: string | undefined;
  let last: number | undefined;
  const reset = () => { down = undefined; last = undefined; };
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== 'Shift' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) { reset(); return; }
    if (event.repeat) return;
    if (down !== undefined) { reset(); return; }
    down = event.code;
  };
  const keyup = (event: KeyboardEvent) => {
    if (event.key !== 'Shift' || down !== event.code || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) { reset(); return; }
    down = undefined;
    const now = performance.now();
    if (last !== undefined && now - last <= 400) { last = undefined; open(); }
    else last = now;
  };
  window.addEventListener('keydown', keydown);
  window.addEventListener('keyup', keyup);
  window.addEventListener('blur', reset);
  window.addEventListener('pointerdown', reset);
  return () => {
    window.removeEventListener('keydown', keydown);
    window.removeEventListener('keyup', keyup);
    window.removeEventListener('blur', reset);
    window.removeEventListener('pointerdown', reset);
  };
}

type Response = { results: SearchResult<SearchMessage>[]; incomplete: boolean };
type Hit = Response['results'][number] | ReturnType<typeof searchDetails>[number] | CustomSearchResult;

const labels = { note: 'Note', context: 'Context', bookmark: 'Bookmark', custom: 'JSON' } as const;

function resultLabel({ target }: Hit) {
  return target.kind === 'message' ? (target.role === 'user' ? 'You' : 'Agent') : labels[target.kind];
}

function resultSource(hit: Hit) {
  return 'folder' in hit && hit.folder ? `${hit.folder} / ${hit.title}` : hit.title;
}

function SearchPreview({ hit, back, open }: { hit: Hit; back: () => void; open: (result: SearchResult) => void }) {
  const preview = useRef<HTMLDivElement>(null);
  const [content, setContent] = useState<string | undefined>(
    'fullText' in hit ? hit.fullText : undefined,
  );
  const [error, setError] = useState('');
  useEffect(() => { preview.current?.focus(); }, []);
  useEffect(() => {
    if (!('path' in hit) || hit.target.kind !== 'message') return;
    const abort = new AbortController();
    const params = new URLSearchParams({ chat: hit.path, role: hit.target.role, entry: hit.target.entryId });
    void fetch(`/api/search/preview?${params}`, { signal: abort.signal }).then(async response => {
      const body = await response.json();
      if (!response.ok || typeof body.text !== 'string') throw new Error(body.error || 'Couldn’t load this message.');
      if (!abort.signal.aborted) setContent(body.text);
    }).catch(error => { if (!abort.signal.aborted) setError(error instanceof Error ? error.message : 'Couldn’t load this message.'); });
    return () => abort.abort();
  }, [hit]);
  const role = hit.target.kind === 'message' ? hit.target.role : undefined;
  return <section className="search-preview" aria-label="Result preview">
    <header>
      <button type="button" className="icon-button" title="Back to results" aria-label="Back to results" onClick={back}><Icon name="chevron" style={{ transform: 'rotate(180deg)' }} /></button>
      <span className="search-message-source"><span>{resultLabel(hit)}</span><span title={resultSource(hit)}>{resultSource(hit)}</span></span>
      {'path' in hit && <button type="button" className="search-open-source" onClick={() => open(hit)}>Go to source</button>}
    </header>
    <div className="search-preview-content" ref={preview} tabIndex={-1} data-role={role}>
      {hit.target.kind === 'custom' && <strong className="search-preview-key">{hit.target.key}</strong>}
      <div className="search-preview-bubble">
        {content !== undefined && (role || hit.target.kind === 'note')
          ? <Markdown text={content} diagrams={false} userAuthored={role === 'user'} />
          : <div className="search-preview-text">{content ?? hit.excerpt}</div>}
      </div>
      {error ? <p role="alert">{error}</p> : content === undefined && <p role="status">Loading…</p>}
    </div>
  </section>;
}

export function SearchAll({ metadata, sessions, onClose, onChoose }: {
  metadata?: Metadata; sessions: SessionItem[];
  onClose: () => void; onChoose: (result: SearchResult) => void;
}) {
  const [input, setInput] = useState('');
  const [reply, setReply] = useState<{ query: string; data?: Response; error?: string }>();
  const [selected, setSelected] = useState(0);
  const [preview, setPreview] = useState<Hit>();
  const [files, setFiles] = useState(loadSearchFiles);
  const [fileError, setFileError] = useState('');
  const [importing, setImporting] = useState(false);
  const listId = useId();
  const rows = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const query = normalizeSearchText(input);
  const [storageRevision, setStorageRevision] = useState(0);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === null || event.key === searchFilesKey) setFiles(loadSearchFiles());
      if (event.key === null || event.key.startsWith('canvas.notes.')) setStorageRevision(version => version + 1);
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, []);
  const custom = useMemo(() => searchCustom(files, query), [files, query]);
  const local = useMemo(() => metadata ? searchDetails(sessions, metadata, query) : [], [metadata, sessions, query, storageRevision]);
  const data = query === reply?.query ? reply.data : undefined;
  const error = query === reply?.query ? reply.error : undefined;
  const results: Hit[] = [...local, ...custom, ...(data?.results ?? [])];
  const active = Math.min(selected, results.length - 1);
  useEffect(() => {
    setReply(undefined); setSelected(0);
    if (!query) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/search?${new URLSearchParams({ q: query })}`, { signal: abort.signal });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Search failed.');
        if (!abort.signal.aborted) setReply({ query, data: payload });
      } catch (failure) {
        if (!abort.signal.aborted) setReply({ query, error: failure instanceof Error ? failure.message : 'Search failed.' });
      }
    }, 200);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [query]);
  async function importFiles(incoming: File[]) {
    if (!incoming.length) return;
    setFileError('');
    setImporting(true);
    try { setFiles(await importSearchFiles(incoming)); }
    catch (failure) { setFileError(failure instanceof Error ? failure.message : 'Couldn’t import search files.'); }
    finally { setImporting(false); }
  }
  function removeFile(name: string) {
    setFileError('');
    const next = loadSearchFiles().filter(file => file.name !== name);
    try { saveSearchFiles(next); setFiles(next); }
    catch { setFileError('Couldn’t remove the search file.'); }
  }
  function back() {
    setPreview(undefined);
    requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
  }
  const optionId = (index: number) => `${listId}-${index}`;
  return <Dialog title="Search All" onClose={preview ? back : onClose} hideHeader dismissOnBackdrop className="search-all-popup">
    <section className="search-all" hidden={!!preview}>
      <div className="search-field"><Icon name="search" size={17} />
        <input aria-label="Search all" placeholder="Search everywhere"
          data-dialog-autofocus ref={field} value={input} maxLength={searchQueryLimit} role="combobox" aria-autocomplete="list"
          aria-controls={listId} aria-expanded={!!results.length} aria-activedescendant={active >= 0 ? optionId(active) : undefined}
          onChange={event => setInput(event.target.value)} onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' && active >= 0) {
              event.preventDefault();
              setPreview(results[active]);
            } else if (results.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault();
              const index = (active + results.length + (event.key === 'ArrowDown' ? 1 : -1)) % results.length;
              setSelected(index);
              rows.current?.children[index]?.scrollIntoView({ block: 'nearest' });
            }
          }} />
        <button type="button" className="icon-button" aria-label="Import JSON" title="Import JSON" disabled={importing}
          onClick={() => fileInput.current?.click()}><Icon name="plus" size={18} /></button>
        <input type="file" ref={fileInput} aria-label="JSON files" accept=".json,application/json" multiple hidden onChange={event => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          void importFiles(files);
        }} />
      </div>
      {fileError && <p role="alert">{fileError}</p>}
      {!query && !!files.length && <section className="search-files" aria-label="Search sources">
        {files.map(({ name }) => <div className="search-file" key={name}>
          <span title={name}>{name}</span>
          <button type="button" className="icon-button" aria-label={`Remove ${name}`} title={`Remove ${name}`} disabled={importing}
            onClick={() => removeFile(name)}><Icon name="trash" size={15} /></button>
        </div>)}
      </section>}
      <div className="search-results">
        <ul id={listId} ref={rows} role="listbox" aria-label="Search results" hidden={!results.length}>
          {results.map((hit, index) => {
            const { target, excerpt, matchStart, matchLength } = hit;
            const matchEnd = matchStart + matchLength;
            const source = resultSource(hit);
            return <li key={JSON.stringify(['path' in hit ? hit.path : '', target])} data-role={target.kind === 'message' ? target.role : undefined}
              id={optionId(index)} role="option" aria-selected={active === index} onMouseDown={event => event.preventDefault()}
              onClick={() => { setSelected(index); setPreview(hit); }}>
              <span className="search-message-source">
                <span>{resultLabel(hit)}</span>
                <span title={source}>{source}</span>
              </span>
              <span className="search-message-bubble">
                {excerpt.slice(0, matchStart)}<mark>{excerpt.slice(matchStart, matchEnd)}</mark>{excerpt.slice(matchEnd)}
              </span>
            </li>;
          })}
        </ul>
        {error ? <p role="alert">{error}</p> : query && !data ? <p role="status">Searching…</p>
          : data?.incomplete ? <p role="status">Some conversation history couldn’t be searched.</p>
          : data && !results.length ? <p role="status">No results</p> : null}
      </div>
    </section>
    {preview && <SearchPreview hit={preview} back={back} open={onChoose} />}
  </Dialog>;
}
