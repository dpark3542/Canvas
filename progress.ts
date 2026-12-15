// Native update_plan notifications are complete replacement snapshots.
export const progressDelayMs = 90_000;
export const progressInstruction = 'Canvas progress checkpoint for this turn only. If at least one meaningful step remains, use update_plan to share a short checklist of completed and remaining work, including a single last step. Update it at meaningful milestones. If finished, do nothing. Do not acknowledge this instruction or carry it into later turns.';
export type ProgressStep = { step: string; status: 'pending' | 'inProgress' | 'completed' };
export type ProgressStepInterval = { step: string; startedAtMs: number; completedAtMs?: number };

export type ProgressCompletionBatch = { steps: string[]; startedAtMs?: number; completedAtMs: number };
export type ProgressObservation = { steps: ProgressStep[]; at: number; batches: ProgressCompletionBatch[] };

export function observeProgressCompletions(previous: ProgressObservation | undefined, steps: ProgressStep[], at: number): ProgressObservation {
  if (previous && previous.steps.length === steps.length &&
      previous.steps.every((step, i) => step.step === steps[i].step && step.status === steps[i].status)) return previous;
  const completed = new Set(steps.filter(step => step.status === 'completed' &&
    steps.filter(other => other.step === step.step).length === 1).map(step => step.step));
  const batches = (previous?.batches ?? []).flatMap(batch => {
    const remaining = batch.steps.filter(step => completed.has(step));
    if (remaining.length === batch.steps.length) return [batch];
    // A rewritten batch can no longer claim shared activity for its old membership.
    return remaining.length ? [{ steps: remaining, completedAtMs: batch.completedAtMs }] : [];
  });
  const newlyCompleted = [...completed].filter(step => !previous?.steps.some(old => old.step === step && old.status === 'completed'));
  if (newlyCompleted.length) batches.push({ steps: newlyCompleted, startedAtMs: previous?.at, completedAtMs: at });
  return { steps, at, batches };
}

export function progressChecklistRows(steps: ProgressStep[], batches: ProgressCompletionBatch[]) {
  const order = { completed: 0, inProgress: 1, pending: 2 };
  const consumed = new Set<ProgressCompletionBatch>();
  return steps.flatMap(({ step, status }, index) => {
    const batch = status === 'completed' ? batches.find(value => value.steps.includes(step)) : undefined;
    if (batch && consumed.has(batch)) return [];
    if (batch) consumed.add(batch);
    return [{ names: batch ? steps.filter(item => batch.steps.includes(item.step)).map(item => item.step) : [step], status, index, batch }];
  }).sort((a, b) => order[a.status] - order[b.status]);
}

// The native plan has neither stable step ids nor historical timestamps. Only
// attribute time and activity while a single unambiguous step was observed.
export function observeProgressStep(intervals: ProgressStepInterval[], steps: ProgressStep[], now: number): ProgressStepInterval[] {
  const working = steps.filter(step => step.status === 'inProgress');
  const label = working.length === 1 ? working[0].step : undefined;
  const current = label && steps.filter(step => step.step === label).length === 1 ? label : undefined;
  const last = intervals.at(-1);
  const open = last && last.completedAtMs === undefined ? last : undefined;
  if (open?.step === current) return intervals;
  const closed = open ? [...intervals.slice(0, -1), { ...open, completedAtMs: Math.max(open.startedAtMs, now) }] : intervals;
  return current ? [...closed.slice(-255), { step: current, startedAtMs: now }] : closed;
}
export function parseProgress(value: unknown): ProgressStep[] | undefined {
  if (!Array.isArray(value) || value.length > 20) return;
  const steps: ProgressStep[] = [];
  for (const entry of value) {
    const label = typeof entry?.step === 'string' ? entry.step.trim() : '';
    const status = entry?.status;
    if (!label || label.length > 300 || !['pending', 'inProgress', 'completed'].includes(status)) return;
    steps.push({ step: label, status });
  }
  return steps;
}
