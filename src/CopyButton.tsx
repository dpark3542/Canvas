import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';

export async function copyText(text: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const input = document.createElement('textarea');
  input.value = text; input.setAttribute('readonly', ''); input.style.cssText = 'position:fixed;opacity:0';
  document.body.append(input); input.select();
  const copied = document.execCommand('copy'); input.remove();
  if (!copied) throw new Error('Copy is unavailable.');
}

export function CopyButton({ text, label = 'Copy message', className, disabled }: { text: string | (() => string); label?: string; className?: string; disabled?: boolean }) {
  const [status, setStatus] = useState<'Copied' | 'Copy failed'>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <button type="button" className={className} disabled={disabled} aria-label={status ?? label} title={status ?? label} data-selection-ignore onClick={() => {
    clearTimeout(timer.current);
    void copyText(typeof text === 'function' ? text() : text).then(() => setStatus('Copied'), () => setStatus('Copy failed')).finally(() => {
      timer.current = setTimeout(() => setStatus(undefined), 2000);
    });
  }}><Icon name={status === 'Copied' ? 'check' : 'copy'} size={17} /></button>;
}
