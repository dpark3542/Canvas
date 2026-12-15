import { useLayoutEffect, useRef, type RefObject } from 'react';

const rowSelector = '[data-sidebar-motion-row]';
const duration = 160;
const easing = 'cubic-bezier(.4, 0, .2, 1)';
type Frame = { row: HTMLElement; top: number; left: number; width: number; height: number; depth: string };
type Layout = { key: string; ids: Set<string>; rows: Map<string, Frame>; ready: boolean };

/** Animate identity changes only. A reorder, collapse, rename, or status update is not a creation/deletion. */
export function useSidebarMotion(tree: RefObject<HTMLElement | null>, ids: string[], ready: boolean) {
  const previous = useRef<Layout>(undefined);
  const animations = useRef(new Set<Animation>());
  useLayoutEffect(() => () => {
    for (const animation of animations.current) animation.cancel();
  }, []);
  useLayoutEffect(() => {
    const nav = tree.current;
    if (!nav) return;
    const before = previous.current;
    const elements = [...nav.querySelectorAll<HTMLElement>(rowSelector)];
    const key = JSON.stringify([ids, elements.map(row => row.dataset.sidebarMotionRow), ready]);
    if (before?.key === key) return;

    for (const animation of animations.current) animation.cancel();
    const viewport = nav.getBoundingClientRect();
    const rows = new Map(elements.map(row => {
      const bounds = row.getBoundingClientRect();
      const depth = getComputedStyle(row).getPropertyValue('--folder-depth');
      const top = bounds.top - viewport.top + nav.scrollTop;
      const left = bounds.left - viewport.left + nav.scrollLeft;
      return [row.dataset.sidebarMotionRow!, { row, top, left, depth, width: bounds.width, height: bounds.height }];
    }));
    const known = new Set(ids);
    previous.current = { key, ids: known, rows, ready };
    if (!before?.ready || !ready || nav.closest('[inert]') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const added = ids.filter(id => !before.ids.has(id));
    const removed = [...before.ids].filter(id => !known.has(id));
    if (!added.length && !removed.length) return;
    const visible = ({ top, height }: Frame) => height > 0 && top + height > nav.scrollTop && top < nav.scrollTop + nav.clientHeight;

    function play(row: HTMLElement, frames: Keyframe[], name: string, done?: () => void) {
      const motion = row.animate(frames, { duration, easing });
      motion.id = name;
      animations.current.add(motion);
      const finish = () => { animations.current.delete(motion); done?.(); };
      motion.onfinish = finish;
      motion.oncancel = finish;
    }

    for (const id of removed) {
      const old = before.rows.get(id);
      if (!old || !visible(old)) continue;
      // The native row is already gone. Animate a noninteractive copy,
      // never a second sidebar action or an obstacle to the new hit targets.
      const ghost = document.createElement('div');
      ghost.className = 'sidebar-motion-ghost folder-sessions';
      ghost.inert = true;
      ghost.setAttribute('aria-hidden', 'true');
      const copy = old.row.cloneNode(true) as HTMLElement;
      copy.removeAttribute('data-sidebar-motion-row');
      for (const node of copy.querySelectorAll('[data-session-path]')) node.removeAttribute('data-session-path');
      Object.assign(ghost.style, { top: `${old.top}px`, left: `${old.left}px`, width: `${old.width}px`, height: `${old.height}px` });
      ghost.style.setProperty('--folder-depth', old.depth);
      ghost.append(copy);
      nav.append(ghost);
      play(ghost, [{ opacity: .85, translate: '0 0' }, { opacity: 0, translate: '-6px 0' }], 'canvas-sidebar-exit', () => ghost.remove());
    }
    const arrivals = new Set(added);
    for (const [id, now] of rows) {
      if (!visible(now)) continue;
      if (arrivals.has(id)) {
        play(now.row, [{ opacity: 0, translate: '-6px 0' }, { opacity: 1, translate: '0 0' }], 'canvas-sidebar-enter');
      } else {
        const old = before.rows.get(id);
        if (!old) continue;
        const delta = old.top - now.top;
        if (Math.abs(delta) > 1 && Math.abs(delta) < nav.clientHeight) {
          play(now.row, [{ translate: `0 ${delta}px` }, { translate: '0 0' }], 'canvas-sidebar-shift');
        }
      }
    }
  });
}
