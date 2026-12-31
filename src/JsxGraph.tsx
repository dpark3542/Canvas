import { CopyButton } from './CopyButton.tsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import type JXG from 'jsxgraph';
import type { CustomRendererProps } from 'streamdown';
import { parseGraph } from './jsxgraph-spec.ts';
import type { GraphSpec } from './jsxgraph-spec.ts';

const colors = ['#2563eb', '#a21caf', '#047857', '#b45309', '#0e7490', '#be123c', '#6d28d9', '#334155'];
type Drawing = { board: JXG.Board; paint: (index: number) => void; sliders: Map<string, number> };
type Shape = JXG.GeometryElement;

function InteractiveBoard({ spec, onError }: { spec: GraphSpec; onError: () => void }) {
  const container = useRef<HTMLDivElement>(null);
  const drawing = useRef<Drawing | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [step, setStep] = useState(0);
  const [values, setValues] = useState(() => new Map(spec.elements.flatMap(e => e.type === 'slider' ? [[e.id, e.value] as const] : [])));
  const frame = spec.steps[step];

  useEffect(() => {
    const node = container.current;
    if (!node) return;
    let disposed = false;
    let release: (() => void) | undefined;
    const sliders = new Map(spec.elements.flatMap(e => e.type === 'slider' ? [[e.id, e.value] as const] : []));
    void import('jsxgraph').then(({ default: JXG }) => {
      if (disposed) return;
      const board = JXG.JSXGraph.initBoard(node, {
        boundingBox: spec.bounds, axis: spec.axes, keepAspectRatio: true,
        showNavigation: false, showCopyright: false, pan: { enabled: false }, zoom: { wheel: false }, resize: { enabled: false, throttle: 0 },
      });
      // Refit the same native board from the declared bounds on every stage
      // resize. Do not repeatedly derive bounds from an earlier aspect ratio.
      const resize = () => {
        const width = node.clientWidth, height = node.clientHeight;
        if (!width || !height || (board.canvasWidth === width && board.canvasHeight === height)) return;
        board.resizeContainer(width, height, true, true);
        board.setBoundingBox(spec.bounds, true, 'keep');
      };
      const observer = new ResizeObserver(resize);
      observer.observe(node);
      release = () => {
        observer.disconnect();
        drawing.current = undefined;
        JXG.JSXGraph.freeBoard(board);
      };
      const objects = new Map<string, { shape: Shape; color: string; point: boolean; free: boolean }>();
      let plotIndex = 0;
      board.suspendUpdate();
      try {
        for (const element of spec.elements) {
          const { id, type } = element;
          if (type === 'slider') continue;
          const point = type === 'point' || type === 'midpoint' || type === 'intersection' || type === 'glider';
          const free = (type === 'point' && !element.fixed) || type === 'glider';
          const color = type === 'plot' || type === 'curve' ? colors[plotIndex++ % colors.length] : point ? colors[0] : '#64748b';
          const attributes = {
            name: point ? id : '', withLabel: point, fixed: !free, highlight: free,
            snapToGrid: false, showInfobox: false, size: free ? 6 : 4, strokeWidth: point ? 1.5 : 2,
            strokeColor: color, fillColor: point ? color : 'none', highlightFillColor: color,
            label: { display: 'internal' as const, parse: false, strokeColor: '#1e293b', fontSize: 14, offset: [9, 8] },
            ...(type === 'polygon' ? { fillColor: '#93c5fd', fillOpacity: 0.15, borders: { strokeColor: color, highlight: false } } : {}),
          };
          const finite = (n: number) => Number.isFinite(n) && Math.abs(n) < 1e12 ? n : NaN;
          let parents: unknown[];
          let renderer: string = type;
          if (type === 'point') parents = element.at;
          else if (type === 'plot') {
            // functiongraph passes a string identity to JessieCode internally.
            // Use a parametric curve with a trusted identity instead.
            renderer = 'curve';
            parents = [(x: number) => x, (x: number) => finite(element.formula(x, sliders)), ...(element.domain ?? [spec.bounds[0], spec.bounds[2]])];
          } else if (type === 'curve') {
            parents = [(t: number) => finite(element.fx(t, sliders)), (t: number) => finite(element.fy(t, sliders)), ...element.domain];
          } else {
            const refs = element.refs.map(ref => objects.get(ref)?.shape);
            parents = type === 'intersection' ? [...refs, element.index] : type === 'glider' ? [...element.at, ...refs] : refs;
          }
          // Renderer names, attribute keys and callable parents all originate here.
          const shape = board.create(renderer, parents, attributes) as Shape;
          objects.set(id, { shape, point, color, free });
        }
      } finally {
        board.unsuspendUpdate();
      }
      const paint = (index: number) => {
        if (!spec.steps.length) return;
        const frame = spec.steps[index], selected = new Set(frame.highlight);
        board.suspendUpdate();
        try {
          for (const [id, { shape, color, point, free }] of objects) {
            const active = frame.active === id, marked = selected.has(id);
            const shade = active ? '#b45309' : marked ? '#2563eb' : '#94a3b8';
            shape.setAttribute({
              strokeColor: shade, strokeWidth: active || marked ? 3 : point ? 1.5 : 2,
              ...(point ? { fillColor: active ? '#fbbf24' : marked ? '#2563eb' : '#f8fafc', highlightFillColor: active ? '#fbbf24' : marked ? '#2563eb' : '#f8fafc', size: active ? 8 : free ? 6 : 4 }
                : { highlightStrokeColor: color, ...(shape.elType === 'polygon' ? { borders: { strokeColor: shade } } : {}) }),
            });
          }
        } finally { board.unsuspendUpdate(); }
      };
      drawing.current = { board, paint, sliders };
      setReady(true);
    }).catch(() => {
      if (!disposed) {
        release?.();
        release = undefined;
        onError();
      }
    });
    return () => { disposed = true; release?.(); };
  }, [spec, onError]);

  useEffect(() => {
    if (!ready || !drawing.current) return;
    const { board, sliders, paint } = drawing.current;
    for (const [name, value] of values) sliders.set(name, value);
    if (frame) paint(step);
    else board.update();
  }, [ready, values, frame, step]);

  useEffect(() => {
    if (!playing || step >= spec.steps.length - 1) return;
    const timer = window.setTimeout(() => {
      if (step + 1 >= spec.steps.length - 1) setPlaying(false);
      setStep(step + 1);
    }, 650);
    return () => clearTimeout(timer);
  }, [playing, step, spec]);

  return <>
    <div className="jsxgraph-board" ref={container} role="group" aria-label="Interactive geometry" data-selection-ignore style={{ visibility: ready ? 'visible' : 'hidden', position: ready ? undefined : 'absolute' }} />
    {!ready && <div className="mermaid-loading" role="status" data-selection-ignore><span className="update-spinner" aria-hidden="true" />Loading diagram…</div>}
    {ready && values.size > 0 && <div className="jsxgraph-sliders" data-selection-ignore>
      {spec.elements.flatMap(e => e.type === 'slider' ? [
        <label key={e.id}>
          <span>{e.id} = <output>{Number(values.get(e.id)?.toPrecision(5))}</output></span>
          <input type="range" aria-label={e.id} min={e.min} max={e.max} step="any" value={values.get(e.id)} onChange={event => {
            const value = event.currentTarget.valueAsNumber;
            setValues(previous => new Map(previous).set(e.id, value));
          }} />
        </label>,
      ] : [])}
    </div>}
    {ready && frame && <div className="jsxgraph-steps" data-selection-ignore>
      <div className="jsxgraph-actions">
        <button type="button" disabled={!step} onClick={() => { setPlaying(false); setStep(step - 1); }}>Back</button>
        <button type="button" disabled={step >= spec.steps.length - 1} onClick={() => { setPlaying(false); setStep(step + 1); }}>Step</button>
        <button type="button" disabled={spec.steps.length < 2} onClick={() => {
          if (!playing && step === spec.steps.length - 1) setStep(0);
          setPlaying(!playing);
        }}>{playing ? 'Pause' : 'Play'}</button>
      </div>
      <div role="status" aria-live={playing ? 'off' : 'polite'}>{frame.label}</div>
    </div>}
  </>;
}

function GraphBlock({ code }: { code: string }) {
  const spec = useMemo(() => {
    try { return parseGraph(code); }
    catch { return undefined; }
  }, [code]);
  const [failed, setFailed] = useState(false);
  const fail = useMemo(() => () => setFailed(true), []);
  if (!spec || failed) return <pre><span role="status">Couldn’t render JSXGraph.{'\n'}</span><code>{code}</code></pre>;
  return <InteractiveBoard spec={spec} onError={fail} />;
}

export function JsxGraph({ code, isIncomplete }: CustomRendererProps) {
  return <figure className="jsxgraph-diagram">
    <CopyButton text={code} label="Copy JSXGraph source" className="block-copy" disabled={isIncomplete} />
    {isIncomplete ? <div className="mermaid-loading" role="status" data-selection-ignore><span className="update-spinner" aria-hidden="true" />Loading diagram…</div> : <GraphBlock key={code} code={code} />}
  </figure>;
}
