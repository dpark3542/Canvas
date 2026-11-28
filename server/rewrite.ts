import { resolve } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';

// RPC first creates this copy through Pi's native clone/fork hooks, then releases
// its writer. Only the SDK appends the replacement branch; source is NEVER written.
export function rewriteClonedSession(copyPath: string, sourcePath: string, entryId: string, text: string): string {
  if (resolve(copyPath) === resolve(sourcePath)) throw new Error('A replacement must use a separate native session.');
  const manager = SessionManager.open(copyPath);
  const branch = manager.getBranch();
  const target = branch.find(entry => entry.id === entryId);
  if (!target) throw new Error('The selected message is not on the cloned branch.');
  const name = manager.getSessionName();
  if (target.parentId) manager.branch(target.parentId); else manager.resetLeaf();
  const timestamp = Date.now();
  let replacementId: string;
  if (target.type === 'custom_message') {
    const images = typeof target.content === 'string' ? [] : target.content.filter(b => b.type === 'image');
    replacementId = manager.appendCustomMessageEntry(target.customType, images.length ? [{ type: 'text', text }, ...images] : text, target.display, target.details);
  } else if (target.type === 'compaction') {
    replacementId = manager.appendCompaction(text, target.firstKeptEntryId === target.id ? null : target.firstKeptEntryId, target.tokensBefore, target.details);
  } else if (target.type === 'branch_summary') {
    replacementId = manager.branchWithSummary(manager.getLeafId(), text, target.details);
  } else if (target.type === 'message') {
    const message = target.message;
    if (message.role === 'assistant') {
      // This is a user-authored replacement, not a new inference or replay of
      // signed reasoning/tool calls. Never manufacture usage or re-run tools.
      replacementId = manager.appendMessage({ role: 'assistant', api: message.api, provider: message.provider, model: message.model,
        content: [{ type: 'text', text }], stopReason: 'stop', timestamp,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    } else if (message.role === 'toolResult') {
      replacementId = manager.appendMessage({ ...message, content: [{ type: 'text', text }, ...message.content.filter(b => b.type === 'image')], usage: undefined, timestamp });
      // Retain the rest of this already-executed parallel result bundle, so the
      // new branch cannot leave sibling tool requests unanswered.
      for (const sibling of branch.slice(branch.findIndex(e => e.id === target.id) + 1)) {
        if (sibling.type === 'message' && sibling.message.role === 'toolResult') manager.appendMessage({ ...sibling.message, usage: undefined });
        else if (sibling.type === 'message' || sibling.type === 'custom_message' || sibling.type === 'compaction' || sibling.type === 'branch_summary') break;
      }
    } else if (message.role === 'bashExecution') {
      replacementId = manager.appendMessage({ ...message, output: text, timestamp });
    } else if (message.role === 'user') {
      const images = typeof message.content === 'string' ? [] : message.content.filter(b => b.type === 'image');
      replacementId = manager.appendMessage({ role: 'user', content: images.length ? [{ type: 'text', text }, ...images] : text, timestamp });
    } else if (message.role === 'custom') {
      const images = typeof message.content === 'string' ? [] : message.content.filter(b => b.type === 'image');
      replacementId = manager.appendMessage({ ...message, content: images.length ? [{ type: 'text', text }, ...images] : text, timestamp });
    } else throw new Error('This entry is not an editable conversation message.');
  } else throw new Error('This entry is not an editable conversation message.');
  manager.appendCustomEntry('canvas.rewrite', { sourceSession: sourcePath, sourceEntry: target.id, replacementId });
  manager.appendSessionInfo(`${name || 'Conversation'} · edited`);
  return manager.getSessionFile()!;
}
