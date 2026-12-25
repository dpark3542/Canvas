export type GoalStatus = 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
export type ThreadGoal = {
  threadId: string;
  objective: string;
  status: GoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
};
export type GoalAction =
  | { action: 'set'; objective: string }
  | { action: 'pause' | 'resume' | 'retry' | 'clear' };

export const goalObjectiveLimit = 4_000;

export function goalSlashCommand(input: string): GoalAction | { action: 'show' } | undefined {
  const match = /^\/goal(?:\s+([\s\S]+))?$/.exec(input.trim());
  if (!match) return;
  const objective = (match[1] ?? '').trim();
  if (!objective) return { action: 'show' };
  if (objective === 'pause' || objective === 'resume' || objective === 'retry' || objective === 'clear') return { action: objective };
  return { action: 'set', objective };
}

/** Intermediate goal turns remain unread, but do not notify. */
export function suppressGoalNotification(status: GoalStatus | undefined): boolean {
  return status !== undefined && status !== 'paused' && status !== 'complete';
}
