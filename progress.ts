// Native update_plan notifications are complete replacement snapshots.
export const progressDelayMs = 90_000;
export const progressInstruction = 'Canvas progress checkpoint for this turn only. If at least one meaningful step remains, use update_plan to share a short checklist of completed and remaining work, including a single last step. Update it at meaningful milestones. If finished, do nothing. Do not acknowledge this instruction or carry it into later turns.';
export type ProgressStep = { step: string; status: 'pending' | 'inProgress' | 'completed' };
// An observed interval belongs to one active group, not necessarily one
// agent-authored step. Keep the singleton format compatible with older logs.
export type ProgressStepInterval = ({ step: string; steps?: never } | { step?: never; steps: string[] }) & { startedAtMs: number; completedAtMs?: number };
export const intervalNames = (interval: ProgressStepInterval): string[] => interval.steps ?? [interval.step];
export const sameProgressNames = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every(name => a.filter(value => value === name).length === b.filter(value => value === name).length);

export type ProgressCompletionBatch = { steps: string[]; startedAtMs?: number; completedAtMs: number; shared?: true };
export type ProgressObservation = { steps: ProgressStep[]; at: number; batches: ProgressCompletionBatch[]; startedAtMs?: number };

export function observeProgressCompletions(previous: ProgressObservation | undefined, steps: ProgressStep[], at: number, turnStartedAtMs?: number): ProgressObservation {
  if (previous && previous.steps.length === steps.length &&
      previous.steps.every((step, i) => step.step === steps[i].step && step.status === steps[i].status)) return previous;
  const start = previous?.startedAtMs ?? turnStartedAtMs;
  const available = new Map<string, number>();
  for (const step of steps) if (step.status === 'completed') available.set(step.step, (available.get(step.step) ?? 0) + 1);
  const consume = (name: string) => {
    const count = available.get(name) ?? 0;
    if (!count) return false;
    available.set(name, count - 1);
    return true;
  };
  const batches = (previous?.batches ?? []).flatMap(batch => {
    const remaining = batch.steps.filter(consume);
    if (remaining.length === batch.steps.length) return [batch];
    // Changing a completion batch cannot erase its real observed interval.
    // The surviving labels share that window, not an individual time.
    return remaining.length ? [{ ...batch, steps: remaining, shared: true as const }] : [];
  });
  const newlyCompleted = steps.filter(step => step.status === 'completed' && consume(step.step)).map(step => step.step);
  if (newlyCompleted.length) {
    const since = previous?.at ?? start;
    batches.push({ steps: newlyCompleted, startedAtMs: since === undefined ? undefined : Math.min(since, at), completedAtMs: at });
  }
  return { steps, at, batches, ...(start === undefined ? {} : { startedAtMs: start }) };
}

// One measured group clock is the union of its observed completion windows;
// overlapping windows never double-count elapsed time. Legacy unknown windows
// are not assigned a made-up duration.
export function completionWindowDuration(windows: readonly ProgressCompletionBatch[]): number | undefined {
  if (!windows.length || windows.some(window => window.startedAtMs === undefined || !Number.isFinite(window.startedAtMs) ||
    !Number.isFinite(window.completedAtMs) || window.completedAtMs < window.startedAtMs)) return;
  const sorted = windows.map(window => [window.startedAtMs!, window.completedAtMs] as const).sort((a,b) => a[0]-b[0]);
  let total = 0, [start,end] = sorted[0];
  for (const [nextStart,nextEnd] of sorted.slice(1)) {
    if (nextStart <= end) end = Math.max(end,nextEnd);
    else { total += end-start; start = nextStart; end = nextEnd; }
  }
  return total + end-start;
}

export type ProgressChecklistRow<S extends ProgressStep['status'] = ProgressStep['status']> = {
  names: string[]; status: S; index: number; batch?: ProgressCompletionBatch;
};
export type ProgressPlan = {
  completed: ProgressChecklistRow<'completed'>[];
  active?: ProgressChecklistRow<'inProgress'>;
  pending: ProgressChecklistRow<'pending'>[];
};

// This is the canonical projection of a native replacement snapshot. It
// contains at most ONE active group by construction. All native labels and
// statuses survive; multiple concurrent steps share a group, not a guess
// about which individual step actually owns a call.
export function progressPlan(steps: readonly ProgressStep[], batches: readonly ProgressCompletionBatch[] = []): ProgressPlan {
  const completed: ProgressChecklistRow<'completed'>[] = [], pending: ProgressChecklistRow<'pending'>[] = [];
  const active: string[] = [];
  let activeIndex = -1;
  const consumed = new Set<ProgressCompletionBatch>();
  const claims = new Map<number, ProgressCompletionBatch>();
  // Match completion occurrences, not merely labels; a duplicate native
  // label is still real work. Never consume a pending or active occurrence.
  const totalFor = (name: string) => steps.filter(step => step.step === name && step.status === 'completed').length;
  const batchedFor = (name: string) => batches.reduce((count, batch) => count + batch.steps.filter(step => step === name).length, 0);
  for (const batch of batches) {
    const indices: number[] = [];
    for (const name of batch.steps) {
      // Ambiguous/incomplete legacy batch coverage must not partially claim
      // one of several indistinguishable labels.
      if (totalFor(name) > 1 && batchedFor(name) !== totalFor(name)) break;
      const index = steps.findIndex((step, i) => step.status === 'completed' && step.step === name &&
        !claims.has(i) && !indices.includes(i));
      if (index < 0) break;
      indices.push(index);
    }
    if (indices.length === batch.steps.length && indices.length) for (const index of indices) claims.set(index,batch);
  }
  for (const [index, { step, status }] of steps.entries()) {
    if (status === 'inProgress') {
      if (activeIndex < 0) activeIndex = index;
      active.push(step);
    } else if (status === 'pending') pending.push({ names: [step], status, index });
    else {
      const batch = claims.get(index);
      if (batch && consumed.has(batch)) continue;
      if (batch) consumed.add(batch);
      completed.push({ names: batch ? steps.filter((_, i) => claims.get(i) === batch).map(item => item.step) : [step], status, index, batch });
    }
  }
  return { completed, active: active.length ? { names: active, status: 'inProgress', index: activeIndex } : undefined, pending };
}

export function progressChecklistRows(steps: ProgressStep[], batches: ProgressCompletionBatch[]) {
  const plan = progressPlan(steps, batches);
  return [...plan.completed, ...(plan.active ? [plan.active] : []), ...plan.pending];
}

// A single clock runs for the observed active group. Never invent individual
// step durations from a concurrent group; even duplicate labels retain one group clock.
export function observeProgressStep(intervals: ProgressStepInterval[], steps: ProgressStep[], now: number): ProgressStepInterval[] {
  const current = progressPlan(steps).active?.names;
  const last = intervals.at(-1);
  const open = last && last.completedAtMs === undefined ? last : undefined;
  if ((!open && !current) || (open && current && sameProgressNames(intervalNames(open), current))) return intervals;
  const closed = open ? [...intervals.slice(0, -1), { ...open, completedAtMs: Math.max(open.startedAtMs, now) }] : intervals;
  return current ? [...closed.slice(-255), current.length === 1 ? { step: current[0], startedAtMs: now } : { steps: current, startedAtMs: now }] : closed;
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
