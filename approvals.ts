export type ApprovalDecision = 'allow' | 'deny';
export type ToolApproval = {
  id: string;
  threadId: string;
  itemId: string;
  kind: 'command' | 'file' | 'permissions';
  reason?: string;
  command?: string;
  cwd?: string;
  details?: string;
  canAllow: boolean;
};
