export type CanvasHook = {
  key: string;
  currentHash: string;
  event: string;
  source: string;
  sourcePath: string;
  trust: 'managed' | 'trusted' | 'modified' | 'untrusted';
  handler: string;
  matcher?: string;
  canTrust: boolean;
};
export type HookAction = 'trust' | 'remove';
export type HooksView = { available: boolean; hooks: CanvasHook[] };
