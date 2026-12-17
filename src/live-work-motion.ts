import { useLayoutEffect, useRef } from 'react';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const easing = 'cubic-bezier(.4, 0, .2, 1)';

// Live activity is a replacement in an existing layout slot, not a disclosure.
// This API only permits paint animation: neither a preview replacement nor an
// arriving child may animate an ancestor's size, position, padding or spacing.
// Keep the reserved row visible on every frame. User-triggered disclosure
// expansion is separate and may intentionally change layout.
function animateActivityArrival(target: HTMLElement) {
  const motion = target.animate([{ opacity: .65 }, { opacity: 1 }], { duration: 140, easing });
  motion.id = 'canvas-tool-arrival';
}

// Use tool identity, not the rendered label or elapsed time. Opening a
// disclosure, streaming output or revisiting a turn isn't a new call.
export function useLiveWorkMotion(live: boolean, toolIds: string[], disclosed: boolean) {
  const root = useRef<HTMLElement>(null);
  const known = useRef<Set<string> | undefined>(undefined);
  const toolsKey = JSON.stringify(toolIds);
  const disclosureFrom = useRef<number | undefined>(undefined);
  const disclosureMotion = useRef<Animation | undefined>(undefined);

  // Capture the *visible* stack height before an explicit toggle (including
  // a toggle during an animation). The next committed layout supplies the
  // destination. Never collapse the already visible preview to zero first.
  function prepareDisclosure() {
    disclosureFrom.current = root.current?.getBoundingClientRect().height;
  }
  useLayoutEffect(() => {
    const from = disclosureFrom.current;
    disclosureFrom.current = undefined;
    const element = root.current;
    if (from === undefined || !element) return;
    disclosureMotion.current?.cancel();
    disclosureMotion.current = undefined;
    if (reducedMotion()) return;
    const to = element.getBoundingClientRect().height;
    if (Math.abs(from - to) < 1) {
      const body = element.querySelector<HTMLElement>('.work-log-details, .live-work-preview, .progress-checklist');
      if (body) animateActivityArrival(body);
      return;
    }
    const motion = element.animate([
      { height: `${from}px`, overflow: 'clip' },
      { height: `${to}px`, overflow: 'clip' },
    ], { duration: 180, easing });
    motion.id = 'canvas-work-disclosure';
    disclosureMotion.current = motion;
  }, [disclosed]);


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
      animateActivityArrival(target);
    }
  }, [live, toolsKey]);

  return { root, prepareDisclosure };
}
