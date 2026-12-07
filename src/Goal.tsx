import { useState } from 'react';
import { goalObjectiveLimit, type GoalAction, type GoalStatus, type ThreadGoal } from '../goals.ts';
import { Dialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';

const statusLabels: Record<GoalStatus, string> = {
  active: 'Active', paused: 'Paused', blocked: 'Blocked', usageLimited: 'Usage limit reached',
  budgetLimited: 'Budget reached', complete: 'Complete',
};
export function GoalIcon() {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="8.75"/><circle cx="12" cy="12" r="4.75"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/></svg>;
}
export function GoalCard({ goal, disabled, onEdit, onAction }: {
  goal: ThreadGoal; disabled: boolean; onEdit: () => void; onAction: (change: GoalAction) => void;
}) {
  const usage = goal.tokenBudget === null ? undefined : `${goal.tokensUsed.toLocaleString()} / ${goal.tokenBudget.toLocaleString()} tokens`;
  return <section className="goal-card" aria-label="Goal" data-status={goal.status}>
    <div className="goal-card-icon"><GoalIcon /></div>
    <div className="goal-card-body">
      <div className="goal-card-objective" title={goal.objective}>{goal.objective}</div>
      <div className="goal-card-status" role="status">{statusLabels[goal.status] || goal.status}{usage ? ` · ${usage}` : ''}</div>
    </div>
    <details className="goal-menu" onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.preventDefault(); event.stopPropagation(); event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }
    }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}>
      <summary className="icon-button" aria-label="Goal options" title="Goal options"><Icon name="more" size={16} /></summary>
      <div className="goal-menu-items">
        <button type="button" disabled={disabled} onClick={event => { event.currentTarget.closest('details')!.open = false; onEdit(); }}>Edit goal</button>
        {goal.status === 'active' ? <button type="button" disabled={disabled} onClick={event => { event.currentTarget.closest('details')!.open = false; onAction({ action:'pause' }); }}>Pause goal</button>
          : goal.status !== 'complete' && <button type="button" disabled={disabled} onClick={event => { event.currentTarget.closest('details')!.open = false; onAction({ action:'resume' }); }}>Resume goal</button>}
        <button type="button" disabled={disabled} onClick={event => { event.currentTarget.closest('details')!.open = false; onAction({ action:'clear' }); }}>Clear goal</button>
      </div>
    </details>
  </section>;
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
