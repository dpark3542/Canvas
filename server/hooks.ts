import type { CanvasHook, HooksView } from '../hooks.ts';
import type { CodexRpc } from './codex.ts';

type HookScope = { threadId: string } | { cwds: string[] };
const hashPattern = /^sha256:[a-f0-9]{64}$/;

export async function listHooks(codex: CodexRpc, scope: HookScope): Promise<HooksView> {
  let result: { data?: { hooks?: Record<string, unknown>[] }[] };
  try { result = await codex.request('hooks/list', scope); }
  catch (error) {
    if (error instanceof Error && /method not found|unknown method|unsupported|not implemented/i.test(error.message)) return { available: false, hooks: [] };
    throw error;
  }
  const hooks: CanvasHook[] = [];
  for (const entry of Array.isArray(result?.data) ? result.data : []) {
    for (const hook of Array.isArray(entry?.hooks) ? entry.hooks : []) {
      if (!hook || hook.enabled !== true || typeof hook.isManaged !== 'boolean' || typeof hook.key !== 'string' || !hook.key || hook.key.length > 4096 || /[\x00-\x1f\x7f]/.test(hook.key) ||
          typeof hook.currentHash !== 'string' || !hashPattern.test(hook.currentHash) ||
          typeof hook.eventName !== 'string' || typeof hook.source !== 'string' || typeof hook.sourcePath !== 'string') continue;
      const trust = hook.isManaged === true || hook.trustStatus === 'managed' ? 'managed' : hook.trustStatus;
      if (trust !== 'managed' && trust !== 'trusted' && trust !== 'modified' && trust !== 'untrusted') continue;
      const command = hook.handlerType === 'command' && typeof hook.command === 'string' ? hook.command : undefined;
      const mcp = hook.handlerType === 'mcpTool' && typeof hook.server === 'string' && typeof hook.tool === 'string' ? `${hook.server} · ${hook.tool}` : undefined;
      hooks.push({ key: hook.key, currentHash: hook.currentHash, event: hook.eventName, source: hook.source, sourcePath: hook.sourcePath,
        trust, handler: command ?? mcp ?? (typeof hook.handlerType === 'string' ? hook.handlerType : 'Hook'), canTrust: !!(command || mcp),
        ...(typeof hook.matcher === 'string' && hook.matcher ? { matcher: hook.matcher } : {}) });
    }
  }
  return { available: Array.isArray(result?.data), hooks };
}

export async function setHookState(codex: CodexRpc, hook: CanvasHook, action: 'trust' | 'remove') {
  // Use the same per-hook state as Codex /hooks. No file supplied by the
  // browser is written; config/batchWrite targets Codex's user config.
  const keyPath = `hooks.state.${JSON.stringify(hook.key)}.${action === 'trust' ? 'trusted_hash' : 'enabled'}`;
  await codex.request('config/batchWrite', {
    edits: [{ keyPath, mergeStrategy: 'upsert', value: action === 'trust' ? hook.currentHash : false }],
    reloadUserConfig: true,
  });
}
