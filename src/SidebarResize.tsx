import { useRef, useState } from 'react';

export function SidebarResize({ width, onResize, onCommit }: { width: number; onResize: (width: number) => void; onCommit: (width: number) => void }) {
  const drag = useRef<{ x: number; width: number; value: number } | undefined>(undefined);
  const [resizing, setResizing] = useState(false);
  const clamp = (value: number) => Math.round(Math.max(220, Math.min(480, value)));
  function finish() {
    if (!drag.current) return;
    const value = drag.current.value; drag.current = undefined;
    setResizing(false); onCommit(value);
  }
  return <div className="sidebar-resize" role="separator" aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin={220} aria-valuemax={480} aria-valuenow={width} tabIndex={0} data-resizing={resizing || undefined} title="Drag to resize · double-click to reset"
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, width, value: width }; setResizing(true);
    }} onPointerMove={event => {
      if (!drag.current) return;
      const value = clamp(drag.current.width + event.clientX - drag.current.x);
      drag.current.value = value; onResize(value);
    }} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onDoubleClick={() => { onResize(284); onCommit(284); }} onKeyDown={event => {
      const value = event.key === 'ArrowLeft' ? width - 16 : event.key === 'ArrowRight' ? width + 16 : event.key === 'Home' ? 220 : event.key === 'End' ? 480 : undefined;
      if (value === undefined) return;
      event.preventDefault(); onResize(clamp(value)); onCommit(clamp(value));
    }} />;
}
