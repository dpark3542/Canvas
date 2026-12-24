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

export function BackgroundWakeCard({ wake, activeGoal, onCancel }: {
  wake: PendingCommandWake; activeGoal: boolean; onCancel: (itemId: string) => void;
}) {
  const [first, ...rest] = wake.commands;
  const waitingForGoal = activeGoal && wake.commands.some(command => command.exited);
  const status = first?.cancelling && !rest.length ? 'Stopping' : waitingForGoal ? 'Waiting for goal' : 'Background';
  const cancel = (entry: PendingCommandWake['commands'][number]) => {
    const label = entry.cancelling ? 'Stopping background command' : entry.exited ? 'Cancel background wake-up' : 'Stop background command';
    return <button type="button" className="icon-button wake-stop" aria-label={label} title={label}
      disabled={entry.cancelling} onClick={() => onCancel(entry.itemId)}><Icon name={entry.exited ? 'close' : 'stop'} size={17} /></button>;
  };
  return <ComposerStatusRow label="Background work" status={status} icon={<Icon name="terminal" size={17} />}
    summary={first && <code title={first.command}>{first.command || 'Shell command'}</code>}
    meta={rest.length > 0 ? `+${rest.length}` : undefined}
    actions={first && <>
      {!rest.length && cancel(first)}
      <ComposerStatusDetails label="Background details">
        <ul className="wake-commands" aria-label="Background commands">{wake.commands.map(entry =>
          <li key={entry.itemId}><code>{entry.command || 'Shell command'}</code>
            {entry.cancelling ? <span>Stopping</span> : entry.exited && <span>{activeGoal ? 'Waiting for goal' : 'Exited'}</span>}
            {rest.length > 0 && cancel(entry)}</li>
        )}</ul>
      </ComposerStatusDetails>
    </>} />;
}
