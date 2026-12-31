import { useEffect, useRef, useState, type PointerEvent, type CSSProperties } from 'react';
import { createMermaidPlugin } from '@streamdown/mermaid';
import type { CustomRendererProps } from 'streamdown';
import { CopyButton } from './CopyButton.tsx';
import { Icon } from './Icon.tsx';

const plugin = createMermaidPlugin({ config: {
  securityLevel: 'strict', startOnLoad: false, theme: 'base',
  fontFamily: '-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif',
  themeVariables: {
    fontSize: '14px', primaryColor: '#eeedfa', primaryBorderColor: '#9390b6', primaryTextColor: '#25233a',
    secondaryColor: '#e1f1ee', secondaryBorderColor: '#80a8a0', secondaryTextColor: '#193832',
    tertiaryColor: '#fff1d9', tertiaryBorderColor: '#bba06f', tertiaryTextColor: '#392b17',
    lineColor: '#77739d', edgeLabelBackground: '#f0eff7',
  },
} });
type Diagram = { code: string; svg: string; width: number; height: number };
const fitted = { x: 0, y: 0, zoom: 1 };
let renderSequence = 0;

function fitSvg(svg: string, code: string): Diagram {
  // Mermaid produces inline SVG for an HTML document, including foreignObject
  // HTML labels and HTML named character references. An XML parser rejects
  // those valid outputs (e.g. &nbsp;). Parse as an inert HTML fragment, exactly
  // as the browser will when inserting the sanitized Mermaid output.
  const template = document.createElement('template');
  template.innerHTML = svg;
  const element = template.content.firstElementChild;
  if (!element || element.localName !== 'svg' || element.namespaceURI !== 'http://www.w3.org/2000/svg') throw new Error('Invalid Mermaid SVG');
  let bounds = element.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number);
  if (!bounds || bounds.length !== 4 || !bounds.every(Number.isFinite) || bounds[2] <= 0 || bounds[3] <= 0) {
    const dimension = (name: string) => /^(?:\d+(?:\.\d+)?|\.\d+)(?:px)?$/.test(element.getAttribute(name) ?? '') ? Number.parseFloat(element.getAttribute(name)!) : NaN;
    const width = dimension('width'), height = dimension('height');
    if (!(width > 0 && height > 0)) throw new Error('Missing Mermaid drawing bounds');
    bounds = [0, 0, width, height];
    element.setAttribute('viewBox', bounds.join(' '));
  }
  // The SVG viewBox is the *only* source of its geometry. The browser contains
  // it in the allocated stage; zoom is relative to that fitted view, never a
  // second scale inferred from a small inline viewport.
  element.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  return { code, svg: element.outerHTML, width: bounds[2], height: bounds[3] };
}

export function MermaidDiagram({ code, isIncomplete }: CustomRendererProps) {
  const frame = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; originX: number; originY: number } | undefined>(undefined);
  const [rendered, setRendered] = useState<Diagram>();
  const [failedCode, setFailedCode] = useState<string>();
  const [view, setView] = useState(fitted);
  const diagram = !isIncomplete && rendered?.code === code ? rendered : undefined;
  useEffect(() => {
    if (isIncomplete) return;
    let current = true;
    void plugin.getMermaid().render('canvas-mermaid-' + ++renderSequence, code).then(({ svg }) => {
      if (current) { setRendered(fitSvg(svg, code)); setView(fitted); }
    }).catch(() => { if (current) setFailedCode(code); });
    return () => { current = false; };
  }, [code, isIncomplete]);
  const reset = () => { drag.current = undefined; setView(fitted); };
  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    node.addEventListener('canvas:fit-visual', reset);
    return () => node.removeEventListener('canvas:fit-visual', reset);
  }, []);
  const zoom = (amount: number) => setView(old => ({ ...old, zoom: Math.max(.1, Math.min(5, old.zoom + amount)) }));
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => { event.preventDefault(); zoom(event.deltaY > 0 ? -.15 : .15); };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [diagram]);
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, originX: view.x, originY: view.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const press = drag.current;
    if (press?.id !== event.pointerId) return;
    setView(old => ({ ...old, x: press.originX + event.clientX - press.x, y: press.originY + event.clientY - press.y }));
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === event.pointerId) drag.current = undefined;
  };
  return <div ref={frame} data-streamdown="mermaid-block" style={diagram ? { '--diagram-width': `${diagram.width}px` } as CSSProperties : undefined}>
    <CopyButton text={code} label="Copy Mermaid source" className="block-copy" disabled={isIncomplete} />
    <div className="mermaid-content" data-streamdown="mermaid">
      {diagram ? <>
        <div ref={stage} className="mermaid-stage" style={{ aspectRatio: diagram.width / diagram.height, '--diagram-width': `${diagram.width}px`, '--diagram-height': `${diagram.height}px` } as CSSProperties} data-visual-stage>
          <div className="mermaid-transform" role="application" aria-label="Diagram pan and zoom" data-selection-ignore
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
            onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
            <div className="mermaid-drawing" role="img" aria-label="Mermaid chart" dangerouslySetInnerHTML={{ __html: diagram.svg }} />
          </div>
        </div>
        <div className="mermaid-controls">
          <button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => zoom(.15)} disabled={view.zoom >= 5}><Icon name="zoomIn" size={16} /></button>
          <button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => zoom(-.15)} disabled={view.zoom <= .1}><Icon name="zoomOut" size={16} /></button>
          <button type="button" title="Reset zoom and pan" aria-label="Reset zoom and pan" onClick={reset}><Icon name="resetView" size={16} /></button>
        </div>
      </> : failedCode === code && !isIncomplete ? <pre><span role="status">Couldn’t render Mermaid.{'\n'}</span><code>{code}</code></pre>
        : <div className="mermaid-loading" role="status"><span className="update-spinner" />Loading diagram…</div>}
    </div>
  </div>;
}
