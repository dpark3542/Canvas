import { useLayoutEffect, useRef, useState } from 'react';
import { outputSelector } from './box-focus.ts';
import { Icon } from './Icon.tsx';

type OutputKind = 'code' | 'diagram' | 'table' | 'image' | 'video';
type Output = { id: number; box: HTMLElement; kind: OutputKind; label: string; type: string };
const clean = (value?: string | null) => value?.trim().replace(/\s+/g, ' ').slice(0, 100) || '';
function mediaName(media: HTMLImageElement | HTMLVideoElement | null) {
  if (!media) return '';
  try {
    const url = new URL(media.getAttribute('src') || '', location.href);
    if (!/^https?:$/.test(url.protocol)) return '';
    const path = url.pathname === '/api/chat-image' || url.pathname === '/api/chat-video' ? url.searchParams.get('path') : url.pathname;
    return clean(decodeURIComponent(path?.split(/[\\/]/).filter(Boolean).at(-1) || ''));
  } catch { return ''; }
}
function describe(box: HTMLElement): Omit<Output, 'id' | 'box'> {
  if (box.matches('.embedded-image-block')) return { kind: 'image', type: 'Image', label: clean(box.dataset.imageLabel) || mediaName(box.querySelector('img')) || 'Image' };
  if (box.matches('.embedded-video-block')) {
    const video = box.querySelector('video');
    return { kind: 'video', type: 'Video', label: clean(video?.title) || mediaName(video) || 'Video' };
  }
  if (box.matches('[data-streamdown="code-block"]')) {
    const source = box.querySelector('pre code');
    const lines = source ? [...source.children].map(line => line.textContent || '') : [];
    const line = clean(lines.find(line => line.trim()) || source?.textContent?.split('\n').find(line => line.trim()));
    return { kind: 'code', type: 'Code', label: line || 'Code block' };
  }
  if (box.matches('[data-streamdown="table-wrapper"]')) {
    return { kind: 'table', type: 'Table', label: clean([...box.querySelectorAll('thead th')].slice(0, 3).map(cell => clean(cell.textContent)).join(' / ')) || 'Table' };
  }
  if (box.matches('[data-streamdown="mermaid-block"]')) {
    const name = [...box.querySelectorAll('.mermaid-drawing .nodeLabel, .mermaid-drawing text, .mermaid-drawing foreignObject')].map(node => clean(node.textContent)).find(Boolean);
    return { kind: 'diagram', type: 'Mermaid', label: name || 'Mermaid diagram' };
  }
  if (box.matches('.tikz-diagram')) return { kind: 'diagram', type: 'TikZ', label: 'TikZ diagram' };
  return { kind: 'diagram', type: 'JSXGraph', label: 'Interactive graph' };
}

// Index the rendered assistant answers, rather than guessing from Markdown
// syntax or making another copy of any image/diagram. This follows the
// conversation's existing history pagination and live render lifecycle.
export function Outputs({ onOpen }: { onOpen: (box: HTMLElement, trigger: HTMLButtonElement) => void }) {
  const section = useRef<HTMLDetailsElement>(null);
  const ids = useRef(new WeakMap<HTMLElement, number>());
  const sequence = useRef(0);
  const [outputs, setOutputs] = useState<Output[]>([]);
  const [earlier, setEarlier] = useState<{ button: HTMLButtonElement; loading: boolean; retry: boolean }>();
  useLayoutEffect(() => {
    const main = section.current?.closest('.app')?.querySelector('main');
    if (!main) return;
    let frame = 0;
    const scan = () => {
      frame = 0;
      const boxes = [...main.querySelectorAll<HTMLElement>(outputSelector)].filter(box => box.closest('.message.assistant .answer-block'));
      const next = boxes.reverse().map(box => {
        let id = ids.current.get(box);
        if (id === undefined) { id = ++sequence.current; ids.current.set(box, id); }
        return { id, box, ...describe(box) };
      });
      setOutputs(previous => previous.length === next.length && previous.every((item, i) =>
        item.id === next[i].id && item.label === next[i].label && item.type === next[i].type) ? previous : next);
      const button = main.querySelector<HTMLButtonElement>('.conversation-inner .history-loader button.history-marker');
      const value = button ? { button, loading: button.disabled, retry: button.closest('.history-error') !== null } : undefined;
      setEarlier(previous => previous?.button === value?.button && previous?.loading === value?.loading && previous?.retry === value?.retry ? previous : value);
    };
    const observer = new MutationObserver(records => {
      if (frame) return;
      const relevant = records.some(record => {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        return target?.closest('.answer-block, .history-loader') ||
          (record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].some(node =>
            node instanceof Element && (node.matches('.conversation, .conversation-inner, .message, .answer-block, .history-loader') ||
              node.querySelector('.conversation, .message.assistant, .answer-block, .history-loader'))));
      });
      if (relevant) frame = requestAnimationFrame(scan);
    });
    observer.observe(main, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-language', 'data-image-state', 'disabled', 'title', 'class'] });
    scan();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  return <details ref={section} className="right-pane-section" open>
    <summary><Icon name="file" size={16} /><span>Outputs</span><span className="right-pane-count">{outputs.length || ''}</span><Icon name="chevron" size={12} /></summary>
    <div className="right-pane-body">
      <ul className="output-list" aria-label="Outputs">{outputs.map(output => <li key={output.id}>
        <button type="button" className="output-row" data-output-kind={output.kind} title={output.label} aria-haspopup="dialog" onClick={event => onOpen(output.box, event.currentTarget)}>
          <Icon name={output.kind} size={16} /><span className="output-row-label">{output.label}</span><span className="output-row-type">{output.type}</span>
        </button>
      </li>)}</ul>
      {earlier && <button className="output-earlier" type="button" disabled={earlier.loading} onClick={() => earlier.button.click()}>{earlier.loading ? 'Loading earlier outputs…' : earlier.retry ? 'Retry loading earlier outputs' : 'Load earlier outputs'}</button>}
    </div>
  </details>;
}
