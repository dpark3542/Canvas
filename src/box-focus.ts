import { useLayoutEffect, type RefObject } from 'react';

export const outputBoxes = [
  ['[data-streamdown="code-block"]', 'code block'],
  ['[data-streamdown="mermaid-block"]', 'Mermaid diagram'],
  ['[data-streamdown="table-wrapper"]', 'table'],
  ['.tikz-diagram', 'TikZ diagram'],
  ['.jsxgraph-diagram', 'JSXGraph diagram'],
  ['.embedded-image-block:has(img)', 'image'],
  ['.embedded-video-block:has(video)', 'video'],
] as const;
const boxes = [...outputBoxes, ['details.tool-block', 'tool call']] as const;
export const outputSelector = outputBoxes.map(([selector]) => selector).join(', ');
// A visual stage is sized by the fullscreen frame; text/data stay in the
// scrollable document layout. The same contract applies to every visual type.
const visualSelector = '[data-streamdown="mermaid-block"], .tikz-diagram, .jsxgraph-diagram, .embedded-image-block, .embedded-video-block';
const selector = boxes.map(([selector]) => selector).join(', ');
const svgNS = 'http://www.w3.org/2000/svg';
const exitTime = 180;
const inspectEvent = 'canvas:inspect-live-tool';
const outputEvent = 'canvas:focus-output';

export function focusOutput(box: HTMLElement, trigger: HTMLElement, close?: () => void) {
  box.dispatchEvent(new CustomEvent(outputEvent, { bubbles: true, detail: { trigger, close } }));
}
type StandaloneInspection = { trigger: HTMLElement; close: () => void };

// A live preview can disappear when another tool starts; its inspector
// lives independently and continues following the original tool ID.
export function focusLiveTool(box: HTMLDetailsElement, trigger: HTMLElement, close: () => void) {
  box.dispatchEvent(new CustomEvent<StandaloneInspection>(inspectEvent, { bubbles: true, detail: { trigger, close } }));
}

function iconButton(label: string, path: string, className: string) {
  const button = document.createElement('button');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.className = className;
  button.dataset.selectionIgnore = '';
  const icon = document.createElementNS(svgNS, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('width', '15');
  icon.setAttribute('height', '15');
  icon.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(svgNS, 'path');
  shape.setAttribute('d', path);
  shape.setAttribute('fill', 'none');
  shape.setAttribute('stroke', 'currentColor');
  shape.setAttribute('stroke-width', '1.7');
  shape.setAttribute('stroke-linecap', 'round');
  shape.setAttribute('stroke-linejoin', 'round');
  icon.append(shape);
  button.append(icon);
  return button;
}

// Lift the existing DOM into the browser's top layer. No cloned tools,
// rerendered diagram, restarted video, or changes to the surrounding chat.
export function useBoxFocus(root: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const app = root.current;
    if (!app || typeof HTMLElement.prototype.showPopover !== 'function') return;
    const controls = new Map<HTMLElement, { trigger: HTMLElement; cleanup: () => void }>();
    let frame = 0;
    let outsidePointer = false;
    let active: { box: HTMLElement; finish: (restoreFocus?: boolean) => void } | undefined;

    function expand(box: HTMLElement, trigger: HTMLElement, label: string, standalone?: StandaloneInspection) {
      active?.finish(false);
      const layout = getComputedStyle(box);
      const spacer = document.createElement(box.tagName === 'SPAN' ? 'span' : 'div');
      spacer.className = 'canvas-box-space';
      spacer.setAttribute('aria-hidden', 'true');
      const bounds = box.getBoundingClientRect();
      const scrollStage = box.querySelector<HTMLElement>(':scope > [data-scroll-stage], :scope > [data-streamdown="code-block-body"]');
      const priorScroll = scrollStage && { top: scrollStage.scrollTop, left: scrollStage.scrollLeft };
      Object.assign(spacer.style, {
        height: `${bounds.height}px`, margin: layout.margin,
        ...(layout.display === 'inline-block' ? { display: 'inline-block', width: `${bounds.width}px`, verticalAlign: layout.verticalAlign } : { display: 'block', width: `${bounds.width}px`, maxWidth: '100%' }),
      });
      if (!standalone) box.before(spacer);
      const restoreClosed = box instanceof HTMLDetailsElement && !box.open;
      if (box instanceof HTMLDetailsElement) box.open = true;
      const close = iconButton('Close expanded view', 'M6 6l12 12M18 6 6 18', 'canvas-box-close');
      const role = box.getAttribute('role');
      const ariaLabel = box.getAttribute('aria-label');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', `Expanded ${label}`);
      box.dataset.boxExpanded = '';
      if (box.matches(visualSelector)) box.dataset.visualFocus = '';
      box.setAttribute('popover', 'auto');
      trigger.setAttribute('aria-expanded', 'true');
      const summary = box instanceof HTMLDetailsElement ? box.querySelector(':scope > summary') : null;
      if (summary) summary.append(close);
      else box.prepend(close);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let disposed = false;

      function finish(restoreFocus = true) {
        if (disposed) return;
        disposed = true;
        clearTimeout(timer);
        box.removeEventListener('toggle', onToggle);
        window.removeEventListener('keydown', onKey, true);
        if (box.matches(':popover-open')) box.hidePopover();
        box.removeAttribute('popover');
        delete box.dataset.boxExpanded;
        delete box.dataset.visualFocus;
        if (role === null) box.removeAttribute('role'); else box.setAttribute('role', role);
        if (ariaLabel === null) box.removeAttribute('aria-label'); else box.setAttribute('aria-label', ariaLabel);
        close.remove();
        spacer.remove();
        if (scrollStage && priorScroll) scrollStage.scrollTo(priorScroll.left, priorScroll.top);
        if (restoreClosed && box instanceof HTMLDetailsElement) box.open = false;
        trigger.setAttribute('aria-expanded', 'false');
        if (active?.box === box) active = undefined;
        if (restoreFocus) {
          const target = trigger.isConnected ? trigger : standalone ? box.closest<HTMLElement>('.conversation') : undefined;
          target?.focus({ preventScroll: true });
        }
        standalone?.close();
      }
      function dismiss() { if (box.matches(':popover-open')) box.hidePopover(); }
      function onToggle() {
        if (box.matches(':popover-open')) return;
        clearTimeout(timer);
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
        else timer = setTimeout(finish, exitTime);
      }
      function onKey(event: KeyboardEvent) {
        if (event.defaultPrevented || event.key !== 'Escape' || !box.matches(':popover-open') ||
            document.querySelector('dialog[open], .capability-picker') ||
            (event.target instanceof Element && event.target.closest('.annotation-editor'))) return;
        if ([...document.querySelectorAll(':popover-open')].some(other => other !== box)) return;
        if (event.repeat) { event.preventDefault(); event.stopPropagation(); return; }
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && box.contains(selection.anchorNode) && box.contains(selection.focusNode)) {
          // Inline selections belong to the conversation annotation controller.
          // A separately mounted indexed output has no annotation controller.
          if (box.closest('.indexed-output-host')) {
            event.preventDefault(); event.stopPropagation(); selection.removeAllRanges();
          }
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
      close.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); dismiss(); });
      box.addEventListener('toggle', onToggle);
      window.addEventListener('keydown', onKey, true);
      active = { box, finish };
      try {
        box.showPopover();
        if (box.hasAttribute('data-visual-focus')) box.dispatchEvent(new Event('canvas:fit-visual'));
        close.focus({ preventScroll: true });
        box.scrollTop = 0; box.scrollLeft = 0;
        scrollStage?.scrollTo(0, 0);
      } catch { finish(); }
    }

    function refresh() {
      frame = 0;
      if (active && !app!.contains(active.box)) active.finish(false);
      for (const [box, { trigger, cleanup }] of controls) {
        if (app!.contains(box) && box.matches(selector) && box.contains(trigger)) continue;
        cleanup();
        delete box.dataset.focusBox;
        controls.delete(box);
      }
      for (const box of app!.querySelectorAll<HTMLElement>(selector)) {
        if (box.closest('.live-tool-inspector-host')) continue;
        if (controls.has(box) || box.parentElement?.closest('.tool-block[data-box-expanded]')) continue;
        const label = boxes.find(([selector]) => box.matches(selector))![1];
        const summary = label === 'tool call' ? box.querySelector<HTMLElement>(':scope > summary') : null;
        const trigger = summary ?? iconButton(`Expand ${label}`, 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5', 'canvas-box-expand');
        trigger.setAttribute('aria-haspopup', 'dialog');
        trigger.setAttribute('aria-expanded', 'false');
        function open(event: MouseEvent) {
          // Let React handle interactive controls inside an already open header.
          if (summary && event.target instanceof Element && event.target.closest('button')) return;
          event.preventDefault();
          event.stopPropagation();
          if (!box.matches(':popover-open')) expand(box, trigger, label);
        }
        trigger.addEventListener('click', open);
        box.dataset.focusBox = '';
        if (!summary) box.append(trigger);
        controls.set(box, { trigger, cleanup: () => {
          trigger.removeEventListener('click', open);
          if (summary) {
            trigger.removeAttribute('aria-haspopup');
            trigger.removeAttribute('aria-expanded');
          } else trigger.remove();
        } });
      }
    }
    function onPointerDown(event: PointerEvent) {
      const box = active?.box;
      const bounds = box?.matches(':popover-open') ? box.getBoundingClientRect() : undefined;
      outsidePointer = !!bounds && (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom);
    }
    function onClick(event: MouseEvent) {
      const outside = outsidePointer;
      outsidePointer = false;
      // Firefox may native-dismiss the popover on pointerup, before the click
      // reaches the sidebar. Consume that one click, not the next interaction.
      if (!outside || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (active?.box.matches(':popover-open')) active.box.hidePopover();
    }
    function onInspect(event: Event) {
      const box = event.target;
      const detail = (event as CustomEvent<StandaloneInspection>).detail;
      if (!(box instanceof HTMLDetailsElement) || !box.matches('.tool-block') || !box.closest('.live-tool-inspector-host') || !detail?.trigger) return;
      box.dataset.focusBox = '';
      expand(box, detail.trigger, 'tool call', detail);
    }
    function onOutput(event: Event) {
      const box = event.target;
      const { trigger, close } = (event as CustomEvent<{ trigger: HTMLElement; close?: () => void }>).detail;
      if (!(box instanceof HTMLElement) || !trigger || !box.matches(outputSelector) || !box.closest('.answer-block')) return;
      const label = outputBoxes.find(([selector]) => box.matches(selector))?.[1];
      if (label && !box.matches(':popover-open')) {
        // A render may have appeared between the catalog's scan and our RAF.
        if (!controls.has(box)) refresh();
        expand(box, trigger, label, close ? { trigger, close } : undefined);
      }
    }
    app.addEventListener(outputEvent, onOutput);
    app.addEventListener(inspectEvent, onInspect);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('click', onClick, true);
    const observer = new MutationObserver(records => {
      if (!frame && records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === Node.ELEMENT_NODE))) {
        frame = requestAnimationFrame(refresh);
      }
    });
    observer.observe(app, { childList: true, subtree: true });
    refresh();
    return () => {
      observer.disconnect();
      app.removeEventListener(inspectEvent, onInspect);
      app.removeEventListener(outputEvent, onOutput);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('click', onClick, true);
      cancelAnimationFrame(frame);
      active?.finish(false);
      for (const [box, { cleanup }] of controls) {
        cleanup();
        delete box.dataset.focusBox;
      }
    };
  }, [root]);
}
