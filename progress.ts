// Native update_plan notifications are complete replacement snapshots.
export const progressDelayMs = 90_000;
export const progressInstruction = 'If at least one meaningful step still remains, use update_plan to publish a short progress checklist. Include what is complete, what you are doing, and what remains. Include the last step even if it is the only one left. Keep it updated as milestones change. If nothing remains, skip it. Do not send a separate chat message about this checklist.';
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
