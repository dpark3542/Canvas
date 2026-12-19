import type { ReactNode } from 'react';
import type { PendingCommandWake } from '../shared.ts';
import { Icon } from './Icon.tsx';

export function ComposerStatusRow({ label, status, icon, summary, meta, actions, hideStatusLabel = false }: {
  label: string; status: string; icon: ReactNode; summary?: ReactNode; meta?: ReactNode; actions?: ReactNode; hideStatusLabel?: boolean;
}) {
  return <section className="composer-status-row" aria-label={label}>
    <span className="composer-status-icon" title={hideStatusLabel ? status : undefined}>{icon}</span>
    <span className={hideStatusLabel ? "sr-only" : "composer-status-label"} role="status">{status}</span>
    <span className="composer-status-summary">{summary}</span>
    {meta && <span className="composer-status-meta">{meta}</span>}
    {actions && <div className="composer-status-actions">{actions}</div>}
  </section>;
}

export function ComposerStatusDetails({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <details className={className ? `composer-status-details ${className}` : "composer-status-details"} onKeyDown={event => {
    if (event.key === 'Escape' && event.currentTarget.open) {
      event.preventDefault(); event.stopPropagation(); event.currentTarget.open = false;
      event.currentTarget.querySelector('summary')?.focus();
    }
  }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}>
    <summary className="icon-button" aria-label={label} title={label}><Icon name="chevron" size={15} /></summary>
    <div className="composer-status-detail-panel">{children}</div>
  </details>;
}

export function BackgroundWakeCard({ wake, activeGoal }: { wake: PendingCommandWake; activeGoal: boolean }) {
  const [first, ...rest] = wake.commands;
  const waitingForGoal = activeGoal && wake.commands.some(command => command.exited);
  const status = waitingForGoal ? 'Waiting for goal' : 'Background';
  return <ComposerStatusRow label="Background work" status={status} icon={<Icon name="terminal" size={17} />}
    summary={first && <code title={first.command}>{first.command || 'Shell command'}</code>}
    meta={rest.length > 0 ? `+${rest.length}` : undefined}
    actions={first && <ComposerStatusDetails label="Background details">
      <ul className="wake-commands" aria-label="Background commands">{wake.commands.map(({ itemId, command, exited }) =>
        <li key={itemId}><code>{command || 'Shell command'}</code>{exited && <span>{activeGoal ? 'Waiting for goal' : 'Exited'}</span>}</li>
      )}</ul>
    </ComposerStatusDetails>} />;
}
