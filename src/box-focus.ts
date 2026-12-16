import { useLayoutEffect, type RefObject } from 'react';

const boxes = [
  ['[data-streamdown="code-block"]', 'code block'],
  ['[data-streamdown="mermaid-block"]', 'Mermaid diagram'],
  ['[data-streamdown="table-wrapper"]', 'table'],
  ['.markdown .katex-display', 'equation'],
  ['.tikz-diagram', 'TikZ diagram'],
  ['.jsxgraph-diagram', 'JSXGraph diagram'],
  ['.embedded-image-block:has(img)', 'image'],
  ['.embedded-video-block:has(video)', 'video'],
  ['details.tool-block', 'tool call'],
] as const;
const selector = boxes.map(([selector]) => selector).join(', ');
const svgNS = 'http://www.w3.org/2000/svg';
const exitTime = 180;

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
    const controls = new Map<HTMLElement, { button: HTMLButtonElement; cleanup: () => void }>();
    let frame = 0;
    let outsidePointer = false;
    let active: { box: HTMLElement; finish: (restoreFocus?: boolean) => void } | undefined;

    function expand(box: HTMLElement, trigger: HTMLElement, label: string) {
      active?.finish(false);
      const layout = getComputedStyle(box);
      const spacer = document.createElement(box.tagName === 'SPAN' ? 'span' : 'div');
      spacer.className = 'canvas-box-space';
      spacer.setAttribute('aria-hidden', 'true');
      const bounds = box.getBoundingClientRect();
      Object.assign(spacer.style, {
        height: `${bounds.height}px`, margin: layout.margin,
        ...(layout.display === 'inline-block' ? { display: 'inline-block', width: `${bounds.width}px`, verticalAlign: layout.verticalAlign } : { display: 'block' }),
      });
      box.before(spacer);
      const restoreClosed = box instanceof HTMLDetailsElement && !box.open;
      if (box instanceof HTMLDetailsElement) box.open = true;
      const close = iconButton('Close expanded view', 'M6 6l12 12M18 6 6 18', 'canvas-box-close');
      const role = box.getAttribute('role');
      const ariaLabel = box.getAttribute('aria-label');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-label', `Expanded ${label}`);
      box.dataset.boxExpanded = '';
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
        if (role === null) box.removeAttribute('role'); else box.setAttribute('role', role);
        if (ariaLabel === null) box.removeAttribute('aria-label'); else box.setAttribute('aria-label', ariaLabel);
        close.remove();
        spacer.remove();
        if (restoreClosed && box instanceof HTMLDetailsElement) box.open = false;
        trigger.setAttribute('aria-expanded', 'false');
        if (active?.box === box) active = undefined;
        if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
      }
      function dismiss() { if (box.matches(':popover-open')) box.hidePopover(); }
      function onToggle() {
        if (box.matches(':popover-open')) return;
        clearTimeout(timer);
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
        else timer = setTimeout(finish, exitTime);
      }
      function onKey(event: KeyboardEvent) {
        if (event.key !== 'Escape' || !box.matches(':popover-open') || (event.target instanceof Element && event.target.closest('.annotation-editor'))) return;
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
        close.focus({ preventScroll: true });
        if (label === 'tool call') box.scrollTop = 0;
      } catch { finish(); }
    }

    function refresh() {
      frame = 0;
      if (active && !app!.contains(active.box)) active.finish(false);
      for (const [box, { button, cleanup }] of controls) {
        if (app!.contains(box) && box.matches(selector) && box.contains(button)) continue;
        cleanup();
        button.remove();
        delete box.dataset.focusBox;
        controls.delete(box);
      }
      for (const box of app!.querySelectorAll<HTMLElement>(selector)) {
        if (controls.has(box) || box.parentElement?.closest('.tool-block[data-box-expanded]')) continue;
        const label = boxes.find(([selector]) => box.matches(selector))![1];
        const button = iconButton(`Expand ${label}`, 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5', 'canvas-box-expand');
        button.setAttribute('aria-haspopup', 'dialog');
        button.setAttribute('aria-expanded', 'false');
        const summary = box instanceof HTMLDetailsElement ? box.querySelector(':scope > summary') as HTMLElement | null : null;
        function open(event: MouseEvent) {
          event.preventDefault();
          event.stopPropagation();
          if (!box.matches(':popover-open')) expand(box, event.currentTarget === summary ? summary! : button, label);
        }
        button.addEventListener('click', open);
        if (summary && label === 'tool call') {
          // The tool row is a single keyboard stop. Its full-screen icon
          // also responds to a pointer, but neither path opens inline.
          summary.setAttribute('aria-haspopup', 'dialog');
          button.tabIndex = -1;
          summary.addEventListener('click', open);
        }
        box.dataset.focusBox = '';
        (summary ?? box).append(button);
        controls.set(box, { button, cleanup: () => {
          summary?.removeEventListener('click', open);
          summary?.removeAttribute('aria-haspopup');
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
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('click', onClick, true);
      cancelAnimationFrame(frame);
      active?.finish(false);
      for (const [box, { button, cleanup }] of controls) {
        cleanup();
        button.remove();
        delete box.dataset.focusBox;
      }
    };
  }, [root]);
}
