import { useLayoutEffect, useRef } from 'react';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easing = 'cubic-bezier(.4, 0, .2, 1)';

// Use tool identity, not the rendered label or elapsed time. Opening a
// disclosure, streaming output or revisiting a turn isn't a new call.
export function useLiveWorkMotion(live: boolean, toolIds: string[]) {
  const root = useRef<HTMLElement>(null);
  const known = useRef<Set<string> | undefined>(undefined);
  const toolsKey = JSON.stringify(toolIds);

  useLayoutEffect(() => {
    const ids: string[] = JSON.parse(toolsKey);
    const before = known.current;
    known.current = new Set(ids);
    if (!live || !before || !root.current || reducedMotion()) return;
    const added = new Set(ids.filter(id => !before.has(id)));
    if (!added.size) return;
    const targets = new Set<HTMLElement>();
    for (const node of root.current.querySelectorAll<HTMLElement>('[data-tool-id]')) {
      if (!added.has(node.dataset.toolId!)) continue;
      const target = node.closest<HTMLElement>('.live-work-preview, .tool-activity');
      if (target?.offsetHeight) targets.add(target);
    }
    for (const target of targets) {
      if ([...targets].some(other => other !== target && other.contains(target))) continue;
      const height = target.offsetHeight;
      const motion = target.animate([
        { minHeight: '0px', maxHeight: '0px', opacity: .45, overflow: 'clip' },
        { minHeight: '0px', maxHeight: `${height}px`, opacity: 1, overflow: 'clip' },
      ], { duration: 140, easing });
      motion.id = 'canvas-tool-arrival';
    }
  }, [live, toolsKey]);

  return root;
}
