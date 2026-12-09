import { useRef, useState } from 'react';
import { sidebarSizes } from '../shared.ts';

export function SidebarResize({ side = 'left', width, max = sidebarSizes.max, onResize, onCommit }: { side?: 'left' | 'right'; width: number; max?: number; onResize: (width: number) => void; onCommit: (width: number) => void }) {
  const drag = useRef<{ x: number; width: number; value: number } | undefined>(undefined);
  const [resizing, setResizing] = useState(false);
  const direction = side === 'left' ? 1 : -1;
  const clamp = (value: number) => Math.round(Math.max(sidebarSizes.min, Math.min(max, value)));
  function finish() {
    if (!drag.current) return;
    const value = drag.current.value; drag.current = undefined;
    setResizing(false); onCommit(value);
  }
  return <div className="sidebar-resize" data-side={side} role="separator" aria-label={side === 'left' ? 'Resize sidebar' : 'Resize Details sidebar'} aria-orientation="vertical" aria-valuemin={sidebarSizes.min} aria-valuemax={max} aria-valuenow={width} tabIndex={0} data-resizing={resizing || undefined} title="Drag to resize · double-click to reset"
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, width, value: width }; setResizing(true);
    }} onPointerMove={event => {
      if (!drag.current) return;
      const value = clamp(drag.current.width + direction * (event.clientX - drag.current.x));
      drag.current.value = value; onResize(value);
    }} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onDoubleClick={() => { const value = clamp(sidebarSizes[side]); onResize(value); onCommit(value); }} onKeyDown={event => {
      const value = event.key === 'ArrowLeft' ? width - 16 * direction : event.key === 'ArrowRight' ? width + 16 * direction : event.key === 'Home' ? sidebarSizes.min : event.key === 'End' ? max : undefined;
      if (value === undefined) return;
      event.preventDefault(); onResize(clamp(value)); onCommit(clamp(value));
    }} />;
}
