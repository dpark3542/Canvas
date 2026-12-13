import { useState } from 'react';
import { goalObjectiveLimit, type GoalAction, type GoalStatus, type ThreadGoal } from '../goals.ts';
import { Dialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import { ComposerStatusDetails, ComposerStatusRow } from './ComposerStatus.tsx';

const statusLabels: Record<GoalStatus, string> = {
  active: 'Pursuing goal', paused: 'Paused goal', blocked: 'Goal blocked', usageLimited: 'Usage limit reached',
  budgetLimited: 'Budget reached', complete: 'Goal achieved',
};
export function GoalIcon() {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="8.75"/><circle cx="12" cy="12" r="4.75"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/></svg>;
}
export function GoalCard({ goal, disabled, onEdit, onAction }: {
  goal: ThreadGoal; disabled: boolean; onEdit: () => void; onAction: (change: GoalAction) => void;
}) {
  const usage = goal.tokenBudget === null ? undefined : `${goal.tokensUsed.toLocaleString()} / ${goal.tokenBudget.toLocaleString()} tokens`;
  const seconds = Math.floor(goal.timeUsedSeconds);
  const elapsed = seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`
    : seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : seconds > 0 ? `${seconds}s` : undefined;
  const action = goal.status === 'active' ? 'pause' : 'resume';
  const actionLabel = action === 'pause' ? 'Pause goal' : 'Resume goal';
  return <ComposerStatusRow label="Goal" status={statusLabels[goal.status]} icon={<GoalIcon />}
    summary={<span title={goal.objective}>{goal.objective}</span>}
    meta={elapsed && <span title="Time spent on goal">{elapsed}</span>}
    actions={<>
      <button type="button" className="icon-button" aria-label="Edit goal" title="Edit goal" disabled={disabled} onClick={onEdit}><Icon name="pencil" size={15} /></button>
      {goal.status !== 'complete' && <button type="button" className="icon-button" aria-label={actionLabel} title={actionLabel} disabled={disabled} onClick={() => onAction({ action })}><Icon name={action === 'pause' ? 'pauseCircle' : 'playCircle'} size={15} /></button>}
      <button type="button" className="icon-button" aria-label="Clear goal" title="Clear goal" disabled={disabled} onClick={() => onAction({ action: 'clear' })}><Icon name="trash" size={15} /></button>
      <ComposerStatusDetails label="Goal details" className="goal-details">
        <div>{goal.objective}</div>
        {(elapsed || usage) && <div className="goal-details-metrics">{[elapsed, usage].filter(Boolean).join(' · ')}</div>}
      </ComposerStatusDetails>
    </>} />;
}

export function GoalDialog({ initial, onClose, onSubmit }: { initial?: string; onClose: () => void; onSubmit: (objective: string) => Promise<unknown> }) {
  const [objective, setObjective] = useState(initial ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  return <Dialog title={initial === undefined ? 'Set goal' : 'Edit goal'} onClose={() => { if (!saving) onClose(); }}>
    <form onSubmit={event => {
      event.preventDefault(); setSaving(true); setError('');
      void onSubmit(objective.trim()).then(onClose, error => setError(error.message)).finally(() => setSaving(false));
    }}>
      <label>Objective<textarea data-dialog-autofocus required rows={5} maxLength={goalObjectiveLimit} value={objective} onChange={event => setObjective(event.target.value)} disabled={saving} placeholder="What should Codex accomplish?" /></label>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" disabled={saving} onClick={onClose}>Cancel</button><button className="primary" disabled={saving || !objective.trim()}>{initial === undefined ? 'Set goal' : 'Save'}</button></div>
    </form>
  </Dialog>;
}
