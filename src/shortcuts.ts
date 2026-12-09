// All shortcut definitions live here. Unspecified modifiers must be absent.
export const shortcuts = {
  expand: { key: 'ArrowUp', alt: true, shift: true, label: 'Ctrl/⌘+. / Alt+Shift+↑' },
  shrink: { key: 'ArrowDown', alt: true, shift: true, label: 'Ctrl/⌘+Shift+. / Alt+Shift+↓' },
  sidebar: { key: 'b', mod: true, label: 'Ctrl/⌘ B' },
  send: { key: 'Enter', label: 'Enter' },
  interrupt: { key: 'Escape', label: 'Escape' },
} satisfies Record<string, { key: string; alt?: boolean; shift?: boolean; mod?: boolean; label: string }>;

type KeyEvent = Pick<KeyboardEvent, 'key' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'isComposing'> & Partial<Pick<KeyboardEvent, 'code'>>;
export function matches(event: KeyEvent, action: keyof typeof shortcuts): boolean {
  if (event.isComposing) return false;
  if ((action === 'expand' || action === 'shrink') &&
      (event.code === 'Period' || event.key === '.' || event.key === '>') &&
      event.ctrlKey !== event.metaKey && !event.altKey && event.shiftKey === (action === 'shrink')) return true;
  const shortcut: { key: string; alt?: boolean; shift?: boolean; mod?: boolean } = shortcuts[action];
  return event.key.toLowerCase() === shortcut.key.toLowerCase() && event.altKey === !!shortcut.alt &&
    event.shiftKey === !!shortcut.shift && (event.ctrlKey || event.metaKey) === !!shortcut.mod;
}
