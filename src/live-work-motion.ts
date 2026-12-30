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

// A compact tool row is a stable layout slot. Keep one visual-only snapshot
// of its last committed contents; the real button always represents the
// latest native call. Crossfade/translate the two paint layers without
// inserting a second row or another inspectable tool.
export function useLiveToolTransition(id: string | undefined) {
  const slot = useRef<HTMLDivElement>(null);
  const previous = useRef<{ id: string; visual: HTMLElement } | undefined>(undefined);
  const cleanup = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => cleanup.current?.(), []);
  useLayoutEffect(() => {
    const container = slot.current;
    const button = container?.querySelector<HTMLButtonElement>(':scope > .live-work-preview > button.live-tool');
    const before = previous.current;
    if (!id || !container || !button) {
      cleanup.current?.();
      previous.current = undefined;
      return;
    }
    // A detached, noninteractive visual snapshot, not another tool instance.
    const visual = document.createElement('div');
    visual.className = 'live-action live-preview-copy';
    for (const child of button.childNodes) visual.append(child.cloneNode(true));
    for (const element of visual.querySelectorAll('[id], [data-tool-id], [data-activity-key]')) {
      element.removeAttribute('id');
      element.removeAttribute('data-tool-id');
      element.removeAttribute('data-activity-key');
    }
    previous.current = { id, visual };
    if (reducedMotion()) { cleanup.current?.(); return; }
    if (!before || before.id === id) return;

    cleanup.current?.();
    const ghost = document.createElement('div');
    ghost.className = 'live-preview-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.append(before.visual);
    container.append(ghost);
    container.dataset.liveTransitioning = 'true';
    // Only the contents move: the row's geometry never changes.
    const options = { duration: 220, easing, fill: 'both' as const };
    const outgoing = ghost.animate([
      { opacity: 1, transform: 'translateY(0)' },
      { opacity: 0, transform: 'translateY(-5px)' },
    ], options);
    const incoming = button.animate([
      { opacity: 0, transform: 'translateY(5px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], options);
    outgoing.id = 'canvas-live-preview-out';
    incoming.id = 'canvas-live-preview-in';
    const finish = () => {
      if (cleanup.current !== finish) return;
      cleanup.current = undefined;
      outgoing.cancel();
      incoming.cancel();
      ghost.remove();
      delete container.dataset.liveTransitioning;
    };
    cleanup.current = finish;
    incoming.onfinish = finish;
  });
  return slot;
}

// Use tool identity, not the rendered label or elapsed time. Opening a
// disclosure, streaming output or revisiting a turn isn't a new call.
export function useLiveWorkMotion(live: boolean, toolIds: string[], disclosureKey: string, restorePosition: () => void) {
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
    if (reducedMotion()) { restorePosition(); return; }
    const to = element.getBoundingClientRect().height;
    if (Math.abs(from - to) < 1) {
      const body = element.querySelector<HTMLElement>('.work-log-details, .live-work-preview, .progress-checklist');
      if (body) animateActivityArrival(body);
      restorePosition();
      return;
    }
    const motion = element.animate([
      { height: `${from}px`, overflow: 'clip' },
      { height: `${to}px`, overflow: 'clip' },
    ], { duration: 180, easing });
    motion.id = 'canvas-work-disclosure';
    disclosureMotion.current = motion;
    // The brief intrinsic-layout change can clamp scrollTop before the animation
    // restores the original height. Correct it before a scroll event mistakes
    // that clamp for an intentional departure from the tail.
    restorePosition();
  }, [disclosureKey]);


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
      if (!target.closest('[data-live-transitioning]')) animateActivityArrival(target);
    }
  }, [live, toolsKey]);

  return { root, prepareDisclosure };
}
