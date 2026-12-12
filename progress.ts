// Native update_plan notifications are complete replacement snapshots.
export const progressDelayMs = 90_000;
export const progressInstruction = 'Canvas progress checkpoint for this turn only. If at least one meaningful step remains, use update_plan to share a short checklist of completed and remaining work, including a single last step. Update it at meaningful milestones. If finished, do nothing. Do not acknowledge this instruction or carry it into later turns.';
export type ProgressStep = { step: string; status: 'pending' | 'inProgress' | 'completed' };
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
