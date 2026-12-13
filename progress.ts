// Native update_plan notifications are complete replacement snapshots.
export const progressDelayMs = 90_000;
export const progressInstruction = 'Canvas progress checkpoint for this turn only. If at least one meaningful step remains, use update_plan to share a short checklist of completed and remaining work, including a single last step. Update it at meaningful milestones. If finished, do nothing. Do not acknowledge this instruction or carry it into later turns.';
export type ProgressStep = { step: string; status: 'pending' | 'inProgress' | 'completed' };
export type ProgressStepInterval = { step: string; startedAtMs: number; completedAtMs?: number };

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
