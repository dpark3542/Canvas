import { useEffect, useId, useRef, useState } from 'react';
import { searchQueryLimit, type SearchResult } from '../search.ts';
import { Dialog } from './Dialog.tsx';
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

type Response = { results: SearchResult[]; incomplete: boolean };
export function SearchAll({ onClose, onChoose }: { onClose: () => void; onChoose: (result: SearchResult) => void }) {
  const [input, setInput] = useState('');
  const [reply, setReply] = useState<{ query: string; data?: Response; error?: string }>();
  const [selected, setSelected] = useState(0);
  const listId = useId();
  const rows = useRef<HTMLUListElement>(null);
  const query = input.trim().replace(/\s+/g, ' ');
  const data = query === reply?.query ? reply.data : undefined;
  const error = query === reply?.query ? reply.error : undefined;
  const results = data?.results ?? [];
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
  const optionId = (index: number) => `${listId}-${index}`;
  return <Dialog title="Search All" onClose={onClose}>
    <section className="search-all">
      <input aria-label="Search chats and messages" placeholder="Search chats and messages" data-dialog-autofocus
        value={input} maxLength={searchQueryLimit} role="combobox" aria-autocomplete="list"
        aria-controls={listId} aria-expanded={!!results.length} aria-activedescendant={results.length ? optionId(selected) : undefined}
        onChange={event => setInput(event.target.value)} onKeyDown={event => {
          if (event.nativeEvent.isComposing || !results.length) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            if (results[selected]) onChoose(results[selected]);
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const index = (selected + results.length + (event.key === 'ArrowDown' ? 1 : -1)) % results.length;
            setSelected(index);
            rows.current?.children[index]?.scrollIntoView({ block: 'nearest' });
          }
        }} />
      <ul id={listId} ref={rows} role="listbox" aria-label="Search results" hidden={!results.length}>
        {results.map(({ path, title, folder, hit }, index) => <li key={JSON.stringify([path, hit?.role, hit?.entryId])}
          id={optionId(index)} role="option" aria-selected={selected === index} onMouseDown={event => event.preventDefault()}
          onClick={() => onChoose(results[index])}>
          <span className="search-row-title"><strong>{title}</strong>{folder && <span>{folder}</span>}</span>
          {hit && <span className="search-excerpt">{hit.excerpt}</span>}
        </li>)}
      </ul>
      {error ? <p role="alert">{error}</p> : query && !data ? <p role="status">Searching…</p>
        : data?.incomplete ? <p role="status">Some conversation history couldn’t be searched.</p>
        : data && !results.length ? <p role="status">No results</p> : null}
    </section>
  </Dialog>;
}
