import { Icon } from './Icon.tsx';

const statusIcons = { read: 'check', working: 'spinner', open: 'progressOpen', paused: 'pause', unread: 'dot', wake: 'clock' } as const;

export function StatusBadge({ state, label, title = label }: { state: keyof typeof statusIcons; label?: string; title?: string }) {
  return <span className={`status-badge indicator-${state}`} role={label ? 'img' : undefined} aria-label={label} title={title} aria-hidden={label ? undefined : true}>
    <Icon name={statusIcons[state]} size={16} />
  </span>;
}
