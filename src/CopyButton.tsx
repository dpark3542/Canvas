import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';

// Called directly from a user's click. A browser can expose clipboard.writeText
// yet reject it (permissions, focus, or browser policy); existence is not success.
export async function copyText(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch { /* Try the browser's synchronous copy operation. */ }

  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const selection = window.getSelection();
  const anchor = selection?.anchorNode, focus = selection?.focusNode;
  const anchorOffset = selection?.anchorOffset ?? 0, focusOffset = selection?.focusOffset ?? 0;
  const inputSelection = focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement
    ? { start: focused.selectionStart, end: focused.selectionEnd, direction: focused.selectionDirection } : undefined;
  const input = document.createElement('textarea');
  input.value = text;
  input.readOnly = true;
  input.tabIndex = -1;
  input.dataset.selectionIgnore = '';
  input.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;font-size:16px';
  // A top-layer inspector must be able to copy without moving/closing it.
  const popover = typeof HTMLElement.prototype.showPopover === 'function' ? document.querySelector('[data-box-expanded]:popover-open') : null;
  const host = focused?.closest('dialog[open]') ?? popover ?? document.body;
  // Preserve the original string even where textarea.value normalizes CRLF.
  const writeOriginal = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  };
  host.append(input);
  input.addEventListener('copy', writeOriginal);
  try {
    input.focus({ preventScroll: true });
    input.select();
    input.setSelectionRange(0, input.value.length);
    if (!document.execCommand('copy')) throw new Error('Copy is unavailable.');
  } finally {
    input.remove();
    focused?.focus({ preventScroll: true });
    if (inputSelection && inputSelection.start !== null && inputSelection.end !== null &&
        (focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement)) {
      focused.setSelectionRange(inputSelection.start, inputSelection.end, inputSelection.direction ?? undefined);
    } else if (anchor?.isConnected && focus?.isConnected) {
      try { selection?.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset); } catch { /* Original selection changed. */ }
    }
  }
}

export function CopyButton({ text, label = 'Copy message', className, disabled, size = 17 }: { text: string | (() => string); label?: string; className?: string; disabled?: boolean; size?: number }) {
  const [status, setStatus] = useState<'Copied' | 'Copy failed'>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const attempt = useRef(0);
  useEffect(() => () => { attempt.current++; clearTimeout(timer.current); }, []);
  return <button type="button" className={className} disabled={disabled} aria-label={status ?? label} title={status ?? label} data-selection-ignore onClick={() => {
    const id = ++attempt.current;
    clearTimeout(timer.current);
    setStatus(undefined);
    void (async () => {
      let result: 'Copied' | 'Copy failed';
      try { await copyText(typeof text === 'function' ? text() : text); result = 'Copied'; }
      catch { result = 'Copy failed'; }
      if (id !== attempt.current) return;
      setStatus(result);
      timer.current = setTimeout(() => setStatus(undefined), 2000);
    })();
  }}><Icon name={status === 'Copied' ? 'check' : status === 'Copy failed' ? 'close' : 'copy'} size={size} /></button>;
}
